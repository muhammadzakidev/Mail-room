import { db, pool } from "./index";
import { accounts, apiKeys, audiences, contacts, templates } from "./schema";
import { generateApiKey } from "../lib/api-keys";

async function seed() {
  console.log("Seeding Mailroom database...");

  // 1. Create 2 accounts + 1 API key each
  const [acc1] = await db
    .insert(accounts)
    .values({ name: "Acme Corp (Free)", dailyQuota: 100 })
    .returning();

  const [acc2] = await db
    .insert(accounts)
    .values({ name: "Newsletter Co (Pro)", dailyQuota: 50000 })
    .returning();

  const key1 = generateApiKey();
  const key2 = generateApiKey();

  await db.insert(apiKeys).values([
    { accountId: acc1.id, prefix: key1.prefix, keyHash: key1.keyHash },
    { accountId: acc2.id, prefix: key2.prefix, keyHash: key2.keyHash },
  ]);

  // 2. Create 3 Handlebars templates on Account 1
  const createdTemplates = await db
    .insert(templates)
    .values([
      {
        accountId: acc1.id,
        name: "Welcome Email",
        subject: "Welcome to Mailroom, {{first_name}}!",
        html: "<h1>Welcome {{first_name}}</h1><p>Thanks for signing up! <a href=\"https://example.com/start\">Get Started</a></p>",
      },
      {
        accountId: acc1.id,
        name: "Password Reset",
        subject: "Reset your password",
        html: "<p>Hi {{first_name}}, click <a href=\"https://example.com/reset\">here</a> to reset your password.</p>",
      },
      {
        accountId: acc1.id,
        name: "Monthly Newsletter",
        subject: "Monthly Update for {{first_name}}",
        html: "<h2>Monthly News</h2><p>Hello {{first_name}}, check out our <a href=\"https://example.com/blog\">latest post</a>.</p>",
      },
    ])
    .returning();

  // 3. Create 1 audience of 10,000 contacts (~1% unsubscribed, ~1% @bounce.test)
  const [audience] = await db
    .insert(audiences)
    .values({ accountId: acc1.id, name: "Main Newsletter (10k)" })
    .returning();

  const BATCH_SIZE = 1000;
  for (let start = 1; start <= 10_000; start += BATCH_SIZE) {
    const rows = [];
    for (let i = start; i < start + BATCH_SIZE; i++) {
      const isBounce = i % 100 === 0; // 1% -> 100 contacts at bounce.test
      const isUnsub = i % 100 === 1; // 1% -> 100 contacts unsubscribed
      rows.push({
        audienceId: audience.id,
        email: isBounce ? `user${i}@bounce.test` : `user${i}@example.com`,
        firstName: `User${i}`,
        status: isUnsub ? "unsubscribed" : "subscribed",
      });
    }
    await db.insert(contacts).values(rows).onConflictDoNothing();
  }

  console.log("\nSeed complete!");
  console.log("Account 1:", acc1.name, "| ID:", acc1.id, "| API Key:", key1.fullKey);
  console.log("Account 2:", acc2.name, "| ID:", acc2.id, "| API Key:", key2.fullKey);
  console.log("Templates:", createdTemplates.map((t) => `${t.name} (${t.id})`).join(", "));
  console.log("Audience:", audience.name, "| ID:", audience.id, "| 10,000 contacts");

  await pool.end();
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
