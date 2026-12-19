import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  SMTP_HOST: z.string().default("mailpit"),
  SMTP_PORT: z.coerce.number().default(1025),
  UPLOAD_DIR: z.string().default("/app/uploads"),
  BASE_URL: z.string().default("http://localhost:3000"),
  SIGNING_SECRET: z.string().min(8).default("dev-signing-secret-change-me"),
  ADMIN_USER: z.string().default("admin"),
  ADMIN_PASSWORD: z.string().default("admin"),
});

export const config = envSchema.parse(process.env);
