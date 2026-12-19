import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mailroom — Email Sending Dashboard",
  description: "Transactional & marketing email platform powered by Fastify, BullMQ, and Redis",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
