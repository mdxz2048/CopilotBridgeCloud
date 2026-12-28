CREATE TABLE "network_attempt_history" (
  "device_id" uuid PRIMARY KEY REFERENCES "devices" ("id") ON DELETE CASCADE,
  "attempts" jsonb NOT NULL,
  CONSTRAINT "network_attempt_count" CHECK (jsonb_typeof("attempts") = 'array' AND jsonb_array_length("attempts") BETWEEN 1 AND 3)
);
