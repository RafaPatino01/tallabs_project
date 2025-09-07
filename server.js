const express = require('express');
const { MongoClient } = require('mongodb');
const axios = require('axios');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// MongoDB connection
let db;
let collection;

// Helper function to generate embeddings using OpenAI API
async function generateEmbedding(inputText) {
    const url = 'https://api.openai.com/v1/embeddings';
    const openai_key = process.env.OPENAI_API_KEY;
    
    if (!openai_key) {
        throw new Error('OPENAI_API_KEY environment variable is not set');
    }
    
    try {
        const response = await axios.post(url, {
            input: inputText,
            model: "text-embedding-3-small"
        }, {
            headers: {
                'Authorization': `Bearer ${openai_key}`,
                'Content-Type': 'application/json'
            }
        });
        
        if (response.status === 200) {
            return response.data.data[0].embedding;
        } else {
            throw new Error(`Failed to receive embedding. Status code: ${response.status}`);
        }
    } catch (error) {
        console.error('❌ OpenAI API error:', error.response?.data || error.message);
        throw new Error(`OpenAI embedding generation failed: ${error.response?.data?.error?.message || error.message}`);
    }
}

// MongoDB connection
async function connectToMongoDB() {
    try {
        const client = new MongoClient(process.env.MONGODB_URI);
        await client.connect();
        console.log('✅ Connected to MongoDB Atlas');
        
        db = client.db(process.env.DATABASE_NAME);
        collection = db.collection(process.env.COLLECTION_NAME);
        
        console.log(`📊 Using database: ${process.env.DATABASE_NAME}`);
        console.log(`📁 Using collection: ${process.env.COLLECTION_NAME}`);
        
    } catch (error) {
        console.error('❌ MongoDB connection error:', error);
        process.exit(1);
    }
}

// Vector Search endpoint
app.post('/vector-search', async (req, res) => {
    try {
        const { query_vector, limit = process.env.DEFAULT_LIMIT, filter = {} } = req.body;
        
        // Validate input
        if (!query_vector || !Array.isArray(query_vector)) {
            return res.status(400).json({
                error: 'query_vector is required and must be an array of numbers'
            });
        }
        
        // Validate limit
        const searchLimit = Math.min(parseInt(limit) || parseInt(process.env.DEFAULT_LIMIT), parseInt(process.env.MAX_LIMIT));
        
        // Build aggregation pipeline for vector search
        const pipeline = [
            {
                $vectorSearch: {
                    index: "vector_search_inventario",
                    path: "embedding",
                    queryVector: query_vector,
                    numCandidates: searchLimit * 10, // Search more candidates for better results
                    limit: searchLimit,
                    filter: filter // Optional filter for additional criteria
                }
            },
            {
                $addFields: {
                    score: { $meta: "vectorSearchScore" }
                }
            },
            {
                $project: {
                    _id: 1,
                    sku: 1,
                    clave: 1,
                    marca: 1,
                    modelo: 1,
                    parte: 1,
                    descripcion: 1,
                    precio: 1,
                    imagen_url: 1,
                    inventario: 1,
                    url: 1,
                    score: 1
                }
            }
        ];
        
        console.log(`🔍 Performing vector search with limit: ${searchLimit}`);
        
        const results = await collection.aggregate(pipeline).toArray();
        
        res.json({
            success: true,
            results: results,
            count: results.length,
            limit: searchLimit,
            query_info: {
                vector_dimension: query_vector.length,
                index_used: "vector_search_inventario",
                filter_applied: Object.keys(filter).length > 0
            }
        });
        
    } catch (error) {
        console.error('❌ Vector search error:', error);
        res.status(500).json({
            success: false,
            error: 'Internal server error during vector search',
            message: error.message
        });
    }
});

// Hybrid Search endpoint with Reciprocal Rank Fusion
app.post('/hybrid-search', async (req, res) => {
    try {
        const { 
            query_vector, 
            query_text, 
            limit = 100,
            vector_weight = 0.5,
            text_weight = 0.5,
            filter = {},
            search_fields = ["descripcion", "marca", "modelo", "clave"]
        } = req.body;
        
        // Validate input
        if (!query_vector && !query_text) {
            return res.status(400).json({
                error: 'Either query_vector or query_text (or both) is required'
            });
        }
        
        if (query_vector && !Array.isArray(query_vector)) {
            return res.status(400).json({
                error: 'query_vector must be an array of numbers'
            });
        }
        
        // Validate weights
        const vectorWeight = Math.max(0, Math.min(1, parseFloat(vector_weight) || 0.5));
        const textWeight = Math.max(0, Math.min(1, parseFloat(text_weight) || 0.5));
        const searchLimit = Math.min(parseInt(limit) || parseInt(process.env.DEFAULT_LIMIT), parseInt(process.env.MAX_LIMIT));
        
        console.log(`🔍 Performing hybrid search - Vector weight: ${vectorWeight}, Text weight: ${textWeight}, Limit: ${searchLimit}`);
        
        // Generate embedding from text if no vector provided but text is available
        let finalQueryVector = query_vector;
        if (!query_vector && query_text) {
            console.log(`🤖 Generating embedding for text query: "${query_text}"`);
            try {
                finalQueryVector = await generateEmbedding(query_text);
                console.log(`✅ Generated embedding with ${finalQueryVector.length} dimensions`);
            } catch (error) {
                console.error('❌ Failed to generate embedding:', error.message);
                // Continue without vector search if embedding generation fails
                finalQueryVector = null;
            }
        }
        
        // Build pipelines for hybrid search
        const pipelines = {};
        
        // Vector search pipeline (if vector provided or generated)
        if (finalQueryVector) {
            pipelines.vectorPipeline = [
                {
                    $vectorSearch: {
                        index: "vector_search_inventario",
                        path: "embedding",
                        queryVector: finalQueryVector,
                        numCandidates: searchLimit * 10,
                        limit: searchLimit,
                        filter: filter
                    }
                }
            ];
        }
        
        // Text search pipeline (if text provided)
        if (query_text) {
            const textSearchConditions = search_fields.map(field => ({
                text: {
                    query: query_text,
                    path: field
                }
            }));
            
            pipelines.textPipeline = [
                {
                    $search: {
                        index: "text_search_inventario",
                        compound: {
                            should: textSearchConditions
                        }
                    }
                },
                { $limit: searchLimit }
            ];
        }
        
        // Execute searches separately and combine results manually
        let vectorResults = [];
        let textResults = [];
        
        // Execute vector search if provided or generated
        if (finalQueryVector) {
            vectorResults = await collection.aggregate([
                {
                    $vectorSearch: {
                        index: "vector_search_inventario",
                        path: "embedding",
                        queryVector: finalQueryVector,
                        numCandidates: searchLimit * 10,
                        limit: searchLimit,
                        filter: filter
                    }
                },
                {
                    $addFields: {
                        vector_score: { $meta: "vectorSearchScore" }
                    }
                },
                {
                    $project: {
                        _id: 1,
                        sku: 1,
                        clave: 1,
                        marca: 1,
                        modelo: 1,
                        parte: 1,
                        descripcion: 1,
                        precio: 1,
                        imagen_url: 1,
                        inventario: 1,
                        url: 1,
                        vector_score: 1
                    }
                }
            ]).toArray();
        }
        
        // Execute text search if provided
        if (query_text) {
            const textSearchConditions = search_fields.map(field => ({
                text: {
                    query: query_text,
                    path: field
                }
            }));
            
            textResults = await collection.aggregate([
                {
                    $search: {
                        index: "text_search_inventario",
                        compound: {
                            should: textSearchConditions
                        }
                    }
                },
                {
                    $addFields: {
                        text_score: { $meta: "searchScore" }
                    }
                },
                {
                    $project: {
                        _id: 1,
                        sku: 1,
                        clave: 1,
                        marca: 1,
                        modelo: 1,
                        parte: 1,
                        descripcion: 1,
                        precio: 1,
                        imagen_url: 1,
                        inventario: 1,
                        url: 1,
                        text_score: 1
                    }
                },
                { $limit: searchLimit }
            ]).toArray();
        }
        
        // Combine results using Reciprocal Rank Fusion (RRF)
        const combinedResults = new Map();
        const k = 60; // RRF constant
        
        // Add vector results with RRF scoring
        vectorResults.forEach((doc, index) => {
            const rrf_score = vectorWeight / (k + index + 1);
            const docId = doc._id.toString();
            
            if (combinedResults.has(docId)) {
                combinedResults.get(docId).hybrid_score += rrf_score;
                combinedResults.get(docId).vector_score = doc.vector_score;
            } else {
                combinedResults.set(docId, {
                    ...doc,
                    hybrid_score: rrf_score,
                    vector_score: doc.vector_score || null,
                    text_score: null
                });
            }
        });
        
        // Add text results with RRF scoring
        textResults.forEach((doc, index) => {
            const rrf_score = textWeight / (k + index + 1);
            const docId = doc._id.toString();
            
            if (combinedResults.has(docId)) {
                combinedResults.get(docId).hybrid_score += rrf_score;
                combinedResults.get(docId).text_score = doc.text_score;
            } else {
                combinedResults.set(docId, {
                    ...doc,
                    hybrid_score: rrf_score,
                    vector_score: null,
                    text_score: doc.text_score || null
                });
            }
        });
        
        // Sort by hybrid score and limit results
        const results = Array.from(combinedResults.values())
            .sort((a, b) => b.hybrid_score - a.hybrid_score)
            .slice(0, searchLimit)
            .map(doc => {
                // Clean up the document for response
                const { vector_score, text_score, hybrid_score, ...cleanDoc } = doc;
                return {
                    ...cleanDoc,
                    scoreDetails: {
                        hybrid_score,
                        vector_score,
                        text_score
                    }
                };
            });
        
        res.json({
            success: true,
            results: results,
            count: results.length,
            limit: searchLimit,
            search_info: {
                vector_search: !!finalQueryVector,
                text_search: !!query_text,
                vector_weight: vectorWeight,
                text_weight: textWeight,
                vector_dimension: finalQueryVector ? finalQueryVector.length : null,
                search_fields: search_fields,
                filter_applied: Object.keys(filter).length > 0,
                embedding_generated: !query_vector && !!finalQueryVector,
                indexes_used: {
                    vector: finalQueryVector ? "vector_search_inventario" : null,
                    text: query_text ? "text_search_inventario" : null
                }
            }
        });
        
    } catch (error) {
        console.error('❌ Hybrid search error:', error);
        res.status(500).json({
            success: false,
            error: 'Internal server error during hybrid search',
            message: error.message
        });
    }
});

// Health check endpoint
app.get('/health', async (req, res) => {
    try {
        // Test database connection
        await collection.findOne({}, { projection: { _id: 1 } });
        
        res.json({
            status: 'healthy',
            database: process.env.DATABASE_NAME,
            collection: process.env.COLLECTION_NAME,
            vector_index: process.env.VECTOR_INDEX_NAME,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        res.status(503).json({
            status: 'unhealthy',
            error: error.message,
            timestamp: new Date().toISOString()
        });
    }
});

// Get collection stats
app.get('/stats', async (req, res) => {
    try {
        const stats = await db.stats();
        const collectionStats = await collection.stats();
        
        res.json({
            database_stats: {
                name: stats.db,
                collections: stats.collections,
                data_size: stats.dataSize,
                index_size: stats.indexSize
            },
            collection_stats: {
                name: collectionStats.ns,
                count: collectionStats.count,
                size: collectionStats.size,
                avg_obj_size: collectionStats.avgObjSize
            }
        });
    } catch (error) {
        res.status(500).json({
            error: 'Failed to get stats',
            message: error.message
        });
    }
});

// Sample search endpoint (for testing without vectors)
app.get('/search', async (req, res) => {
    try {
        const { q, limit = 10 } = req.query;
        
        if (!q) {
            return res.status(400).json({ error: 'Query parameter "q" is required' });
        }
        
        const searchLimit = Math.min(parseInt(limit), parseInt(process.env.MAX_LIMIT));
        
        // Split search query into individual terms for better matching
        const searchTerms = q.trim().split(/\s+/);
        
        let searchQuery;
        if (searchTerms.length === 1) {
            // Single term - search in any field
            searchQuery = {
                $or: [
                    { descripcion: { $regex: q, $options: 'i' } },
                    { marca: { $regex: q, $options: 'i' } },
                    { modelo: { $regex: q, $options: 'i' } },
                    { sku: { $regex: q, $options: 'i' } }
                ]
            };
        } else {
            // Multiple terms - all terms must match (across different fields)
            searchQuery = {
                $and: searchTerms.map(term => ({
                    $or: [
                        { descripcion: { $regex: term, $options: 'i' } },
                        { marca: { $regex: term, $options: 'i' } },
                        { modelo: { $regex: term, $options: 'i' } },
                        { sku: { $regex: term, $options: 'i' } }
                    ]
                }))
            };
        }
        
        const results = await collection.find(searchQuery, {
            projection: {
                sku: 1,
                clave: 1,
                marca: 1,
                modelo: 1,
                parte: 1,
                descripcion: 1,
                precio: 1,
                imagen_url: 1,
                inventario: 1,
                url: 1,
                _id: 1
            }
        }).limit(searchLimit).toArray();
        
        res.json({
            success: true,
            results: results,
            count: results.length,
            query: q,
            limit: searchLimit
        });
        
    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Search failed',
            message: error.message
        });
    }
});

// Start server
async function startServer() {
    await connectToMongoDB();
    
    app.listen(PORT, () => {
        console.log('🚀 Vector Search API Server started');
        console.log(`📡 Server running on http://localhost:${PORT}`);
        console.log('');
        console.log('Available endpoints:');
        console.log(`  POST /vector-search - Vector similarity search`);
        console.log(`  POST /hybrid-search - Hybrid search with auto-embedding`);
        console.log(`  GET  /search?q=query - Text search`);
        console.log(`  GET  /health - Health check`);
        console.log(`  GET  /stats - Database statistics`);
    });
}

startServer().catch(console.error);
