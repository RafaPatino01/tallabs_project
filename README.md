# TALLABS Vector Search API

A Node.js Express server that provides vector search capabilities for the TALLABS inventory using MongoDB Atlas Vector Search.

## Features

- **Vector Search**: Perform similarity search using embedding vectors
- **Configurable Results**: Customizable result limits (default: 15, max: 100)
- **Text Search**: Fallback text-based search functionality
- **Health Monitoring**: Health check and database statistics endpoints
- **CORS Enabled**: Ready for frontend integration

## Setup

### 1. Install Dependencies
```bash
cd vector-search-api
npm install
```

### 2. Configure Environment
Edit `.env` file with your MongoDB credentials (already configured).

### 3. Start the Server
```bash
# Development mode (with auto-restart)
npm run dev

# Production mode
npm start
```

## API Endpoints

### Vector Search
```http
POST /vector-search
Content-Type: application/json

{
  "query_vector": [0.1, 0.2, 0.3, ...],  // Required: embedding vector
  "limit": 15,                            // Optional: number of results (default: 15)
  "filter": {}                            // Optional: additional MongoDB filter
}
```

### Hybrid Search (Reciprocal Rank Fusion)
```http
POST /hybrid-search
Content-Type: application/json

{
  "query_vector": [0.1, 0.2, 0.3, ...],     // Optional: embedding vector
  "query_text": "chevrolet aleron",          // Optional: text query
  "limit": 15,                              // Optional: number of results (default: 15)
  "vector_weight": 0.7,                     // Optional: vector search weight (0-1, default: 0.5)
  "text_weight": 0.3,                       // Optional: text search weight (0-1, default: 0.5)
  "search_fields": ["descripcion", "marca"], // Optional: fields to search (default: all)
  "filter": {}                              // Optional: additional MongoDB filter
}
```

**Response:**
```json
{
  "success": true,
  "results": [
    {
      "_id": "...",
      "sku": "CVC9AL081",
      "marca": "CHEVROLET",
      "modelo": "CHEV. PU",
      "descripcion": "ALERON DEL CHEV PU 07-13 C/HOYO P/PINT L",
      "precio": 812.0,
      "scoreDetails": {
        "value": 0.85,
        "details": [
          {
            "inputPipelineName": "vectorPipeline",
            "rank": 1,
            "weight": 0.7,
            "value": 0.95
          },
          {
            "inputPipelineName": "textPipeline", 
            "rank": 3,
            "weight": 0.3,
            "value": 0.75
          }
        ]
      }
    }
  ],
  "count": 15,
  "search_info": {
    "vector_search": true,
    "text_search": true,
    "vector_weight": 0.7,
    "text_weight": 0.3,
    "indexes_used": {
      "vector": "vector_search_inventario",
      "text": "text_search_inventario"
    }
  }
}
```

### Text Search (Fallback)
```http
GET /search?q=chevrolet&limit=10
```

### Health Check
```http
GET /health
```

### Database Statistics
```http
GET /stats
```

## MongoDB Atlas Vector Search Setup

To use vector search, you need to create a vector search index in MongoDB Atlas:

1. Go to MongoDB Atlas → Database → Search
2. Create Search Index
3. Use this configuration:

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 1536,
      "similarity": "cosine"
    }
  ]
}
```

4. Name the index: `embedding`

## Environment Variables

- `MONGODB_URI`: MongoDB Atlas connection string
- `DATABASE_NAME`: Database name (TALLABS_DB)
- `COLLECTION_NAME`: Collection name (TALLABS_INVENTARIO)
- `VECTOR_INDEX_NAME`: Vector search index name (embedding)
- `PORT`: Server port (default: 3000)
- `DEFAULT_LIMIT`: Default search results limit (15)
- `MAX_LIMIT`: Maximum allowed results limit (100)

## Usage Examples

### Hybrid Search with JavaScript
```javascript
// Hybrid search combining vector and text
const response = await fetch('http://localhost:3000/hybrid-search', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    query_vector: [0.1, 0.2, 0.3, /* ... your embedding vector ... */],
    query_text: "chevrolet aleron",
    limit: 20,
    vector_weight: 0.7,  // Favor vector search
    text_weight: 0.3,    // Less weight on text search
    search_fields: ["descripcion", "marca", "modelo"],
    filter: { marca: "CHEVROLET" }  // Optional filter
  })
});

const data = await response.json();
console.log(data.results);
console.log('Search info:', data.search_info);

// Vector-only search
const vectorResponse = await fetch('http://localhost:3000/vector-search', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    query_vector: [0.1, 0.2, 0.3, /* ... your embedding vector ... */],
    limit: 20,
    filter: { marca: "CHEVROLET" }
  })
});
```

### Text Search with JavaScript
```javascript
const response = await fetch('http://localhost:3000/search?q=aleron&limit=10');
const data = await response.json();
console.log(data.results);
```
