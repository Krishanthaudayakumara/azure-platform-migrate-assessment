import axios, { AxiosError } from "axios";
import pino from "pino";
import * as fs from "fs";
import * as path from "path";

// Setup logger
const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  transport: {
    target: "pino-pretty",
    options: {
      colorize: true,
    },
  },
});

// Configuration from environment
const DIRECTUS_API_URL = process.env.DIRECTUS_API_URL || "http://localhost:8055";
const DIRECTUS_TOKEN = process.env.DIRECTUS_TOKEN || "your_admin_token";
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || "10");
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES || "3");
const RETRY_DELAY_MS = parseInt(process.env.RETRY_DELAY_MS || "1000");

// Source data format (Sanity)
interface SanityListing {
  _id: string;
  title: string;
  price: number;
  suburb: string;
  publishedAt: string;
  active: boolean;
}

// Target data format (Directus: property_listings)
interface DirectusListing {
  external_id: string;
  listing_title: string;
  asking_price: number;
  location: string;
  date_published: string;
  status: "published" | "draft";
}

// Migration result tracking
interface MigrationResult {
  id: string;
  success: boolean;
  error?: string;
  retries: number;
  duration: number;
}

/**
 * Transform Sanity listing to Directus format
 */
function transformListing(sanityListing: SanityListing): DirectusListing {
  return {
    external_id: sanityListing._id,
    listing_title: sanityListing.title,
    asking_price: sanityListing.price,
    location: sanityListing.suburb,
    date_published: sanityListing.publishedAt,
    status: sanityListing.active ? "published" : "draft",
  };
}

/**
 * Retry logic with exponential backoff
 */
async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = MAX_RETRIES,
  initialDelayMs: number = RETRY_DELAY_MS
): Promise<T> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error as Error;
      if (attempt < maxRetries - 1) {
        const delayMs = initialDelayMs * Math.pow(2, attempt);
        logger.warn(
          { attempt: attempt + 1, nextRetryMs: delayMs, error: lastError.message },
          "Retry attempt"
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  throw lastError || new Error("Max retries exceeded");
}

/**
 * POST a single listing to Directus with retry
 */
async function postListing(
  listing: DirectusListing
): Promise<{ id: string; created: string }> {
  return retryWithBackoff(async () => {
    const response = await axios.post(
      `${DIRECTUS_API_URL}/items/property_listings`,
      listing,
      {
        headers: {
          Authorization: `Bearer ${DIRECTUS_TOKEN}`,
          "Content-Type": "application/json",
        },
        timeout: 10000,
      }
    );

    return response.data.data;
  });
}

/**
 * Migrate listings with error handling and progress tracking
 */
async function migrationListings(
  sourceListings: SanityListing[]
): Promise<MigrationResult[]> {
  const results: MigrationResult[] = [];
  let successCount = 0;
  let failureCount = 0;

  logger.info(
    { totalListings: sourceListings.length },
    "Starting migration"
  );

  // Process in batches for better resource management
  for (let i = 0; i < sourceListings.length; i += BATCH_SIZE) {
    const batch = sourceListings.slice(i, i + BATCH_SIZE);
    const batchNumber = Math.floor(i / BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(sourceListings.length / BATCH_SIZE);

    logger.info(
      { batch: batchNumber, totalBatches, batchSize: batch.length },
      "Processing batch"
    );

    // Process batch in parallel but with controlled concurrency
    const batchPromises = batch.map(async (sanityListing) => {
      const startTime = Date.now();
      let retries = 0;

      try {
        const directusListing = transformListing(sanityListing);

        await retryWithBackoff(
          async () => {
            return await postListing(directusListing);
          },
          MAX_RETRIES,
          RETRY_DELAY_MS
        );

        successCount++;
        logger.debug(
          { id: sanityListing._id, duration: Date.now() - startTime },
          "Listing migrated successfully"
        );

        return {
          id: sanityListing._id,
          success: true,
          retries,
          duration: Date.now() - startTime,
        };
      } catch (error) {
        failureCount++;
        const errorMessage = error instanceof Error ? error.message : String(error);

        logger.error(
          {
            id: sanityListing._id,
            error: errorMessage,
            duration: Date.now() - startTime,
          },
          "Failed to migrate listing"
        );

        return {
          id: sanityListing._id,
          success: false,
          error: errorMessage,
          retries: MAX_RETRIES,
          duration: Date.now() - startTime,
        };
      }
    });

    // Wait for all items in batch to complete (continue on error)
    const batchResults = await Promise.all(batchPromises);
    results.push(...batchResults);

    // Progress update after each batch
    logger.info(
      { processed: i + batch.length, success: successCount, failures: failureCount },
      "Batch completed"
    );
  }

  return results;
}

/**
 * Load sample data (in production, this would fetch from Sanity API)
 */
function loadSampleData(): SanityListing[] {
  return [
    {
      _id: "abc123",
      title: "Modern 2BR in Parramatta",
      price: 850000,
      suburb: "Parramatta",
      publishedAt: "2025-03-15",
      active: true,
    },
    {
      _id: "def456",
      title: "Luxury Penthouse Sydney CBD",
      price: 2400000,
      suburb: "Sydney",
      publishedAt: "2025-04-01",
      active: true,
    },
  ];
}

/**
 * Generate migration report
 */
function generateReport(results: MigrationResult[]): void {
  const successful = results.filter((r) => r.success).length;
  const failed = results.filter((r) => !r.success).length;
  const totalDuration = results.reduce((sum, r) => sum + r.duration, 0);
  const avgDuration =
    results.length > 0 ? totalDuration / results.length : 0;

  logger.info({
    total: results.length,
    successful,
    failed,
    successRate: ((successful / results.length) * 100).toFixed(2) + "%",
    totalDurationMs: totalDuration,
    avgDurationMs: avgDuration.toFixed(2),
  }, "Migration Summary");

  // Write detailed report to file
  const reportPath = path.join(process.cwd(), "migration-report.json");
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        summary: {
          total: results.length,
          successful,
          failed,
          successRate: ((successful / results.length) * 100).toFixed(2) + "%",
        },
        details: results,
      },
      null,
      2
    )
  );

  logger.info({ reportPath }, "Report written to file");
}

/**
 * Main migration function
 */
async function main(): Promise<void> {
  try {
    logger.info("Migration started");

    // Validate configuration
    if (!DIRECTUS_TOKEN || DIRECTUS_TOKEN === "your_admin_token") {
      throw new Error(
        "DIRECTUS_TOKEN not set. Please provide a valid token via environment variable."
      );
    }

    // Load source data
    const sourceListings = loadSampleData();

    if (sourceListings.length === 0) {
      logger.warn("No listings found to migrate");
      return;
    }

    // Perform migration
    const results = await migrationListings(sourceListings);

    // Generate report
    generateReport(results);

    // Exit with appropriate code
    const failureCount = results.filter((r) => !r.success).length;
    if (failureCount > 0) {
      logger.warn(
        { failures: failureCount },
        "Migration completed with errors"
      );
      process.exit(1);
    } else {
      logger.info("Migration completed successfully");
      process.exit(0);
    }
  } catch (error) {
    logger.error(error, "Fatal error during migration");
    process.exit(1);
  }
}

// Run migration
main();
