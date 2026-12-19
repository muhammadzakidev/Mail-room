import nodemailer from "nodemailer";
import { config } from "../config";

export const mailer = nodemailer.createTransport({
  host: config.SMTP_HOST,
  port: config.SMTP_PORT,
  secure: false,
});
