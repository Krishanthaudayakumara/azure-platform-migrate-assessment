# Scaling for 10,000+ Records

## Pagination & Chunking Strategy

### Current Approach (Suitable for ~1000 records)
- Load all source records into memory
- Process in configurable batches (default 10)
- Continue on individual failures

### For 10,000+ Records: Required Changes

#### 1. Streaming/Pagination on Source
- **Problem:** Loading 10k+ records into memory is inefficient
- **Solution:** Implement cursor-based pagination on source (Sanity API)
- Fetch records in chunks of 100-500
- Process immediately, don't accumulate
- Resume from cursor on retry (idempotency key via external_id)

```typescript
async function fetchSourceInBatches(pageSize = 500) {
  let cursor = null;
  while (true) {
    const response = await sanityClient.fetch(
      `*[_type == "property"] | order(_id) | ${cursor ? `[${cursor}:]` : ''}[0...${pageSize}]`
    );
    if (response.length === 0) break;
    yield response;
    cursor = response[response.length - 1]._id;
  }
}
```

#### 2. Parallel Processing with Rate Limiting
- Current: Sequential batch processing
- Improved: Concurrent requests (5-10) with backpressure
- Use queue library (p-queue) to respect API rate limits
- Monitor 429 responses; back off and retry

```typescript
const queue = new PQueue({ concurrency: 10, interval: 1000, intervalCap: 100 });
for (const listing of listings) {
  await queue.add(() => postListing(listing));
}
```

#### 3. Idempotency & Resumability
- **Problem:** Network failures mid-migration means re-running restarts from beginning
- **Solution:** 
  - Use external_id as unique constraint in Directus
  - Track processed IDs in checkpoints (local DB or S3)
  - On restart, query which records already migrated
  - Resume from last checkpoint

#### 4. Dead Letter Queue (DLQ)
- Records that fail after max retries go to DLQ
- Separate manual review & fix process
- Don't block migration on systematic failures
- Log to DLQ: id, error, attempts, timestamp

#### 5. Monitoring & Observability
- Emit metrics: records/sec throughput, error rate, latency
- For 10k records: expect 10-30min depending on API
- Alert on sustained high error rates (>5%)

#### 6. Database Considerations
- Batch UPSERT operations (10-100 per request if API supports)
- Index external_id for lookups on resume
- Pre-create collection schema; validate before migration

#### 7. Environment-Specific Tuning
- Dev/Test: concurrency=3, batch=10, retries=3
- Production: concurrency=10, batch=100, retries=5, checkpoint every 1000 records

---

**Production ML Migration Summary:** Stream source → Queue with concurrency control → Checkpoint progress → Handle DLQ → Monitor throughput. This pattern scales to 100k+ records without memory issues.
