import fs from "fs";
import path from "path";
import { Job } from "bullmq";
import { parse } from "csv-parse";
import { eq } from "drizzle-orm";
import pino from "pino";
import { config } from "../config";
import { db } from "../db";
import { contacts, imports } from "../db/schema";
import { ImportJobData } from "../queues/imports";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BATCH_SIZE = 500;
const PROGRESS_INTERVAL = 1000;

export async function processImportJob(job: Job<ImportJobData>, logger: pino.Logger) {
  const { importId } = job.data;
  const log = logger.child({
    jobId: job.id,
    queue: "imports",
    attempt: job.attemptsMade + 1,
    importId,
  });

  const [imp] = await db
    .select()
    .from(imports)
    .where(eq(imports.id, importId))
    .limit(1);

  if (!imp) {
    log.warn("Import row not found, skipping");
    return;
  }

  await db
    .update(imports)
    .set({ status: "processing" })
    .where(eq(imports.id, importId));

  const reportPath = path.join(config.UPLOAD_DIR, `${importId}-invalid.csv`);
  const reportStream = fs.createWriteStream(reportPath);
  reportStream.write("row,email,reason\n");

  let processedRows = 0;
  let invalidRows = 0;
  let batch: Array<{
    audienceId: string;
    email: string;
    firstName: string | null;
    status: string;
  }> = [];

  try {
    const parser = fs.createReadStream(imp.filePath).pipe(
      parse({
        columns: true,
        trim: true,
        skip_empty_lines: true,
        relax_column_count: true,
      })
    );

    for await (const record of parser) {
      processedRows++;
      const rawEmail = String(record.email || "").trim().toLowerCase();
      const firstName = record.first_name || record.firstName || null;
      const status = record.status === "unsubscribed" ? "unsubscribed" : "subscribed";

      if (!rawEmail || !EMAIL_REGEX.test(rawEmail)) {
        invalidRows++;
        reportStream.write(`${processedRows},"${rawEmail.replace(/"/g, '""')}",invalid_email\n`);
      } else {
        batch.push({
          audienceId: imp.audienceId,
          email: rawEmail,
          firstName: firstName ? String(firstName).trim() : null,
          status,
        });
      }

      if (batch.length >= BATCH_SIZE) {
        await db.insert(contacts).values(batch).onConflictDoNothing();
        batch = [];
      }

      if (processedRows % PROGRESS_INTERVAL === 0) {
        await job.updateProgress(processedRows);
        await db
          .update(imports)
          .set({ progress: processedRows, invalidRows })
          .where(eq(imports.id, importId));
        log.info({ processedRows, invalidRows }, "CSV import progress");
      }
    }

    // Flush remaining rows
    if (batch.length > 0) {
      await db.insert(contacts).values(batch).onConflictDoNothing();
    }

    reportStream.end();

    await job.updateProgress(processedRows);
    await db
      .update(imports)
      .set({
        status: "completed",
        progress: processedRows,
        totalRows: processedRows,
        invalidRows,
        reportPath,
      })
      .where(eq(imports.id, importId));

    log.info({ totalRows: processedRows, invalidRows }, "CSV import completed");
  } catch (err) {
    reportStream.end();
    await db
      .update(imports)
      .set({ status: "failed", progress: processedRows, invalidRows })
      .where(eq(imports.id, importId));
    throw err;
  }
}
