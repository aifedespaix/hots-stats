import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { replayPayloadSchema } from "./replay-payload";

// Full payloads the Python daemon's parser produced from real .StormReplay files, regenerated
// by `python -m tests.golden_replays` in daemon-python/ (and checked against the parser's
// current output by its golden test, so they can't silently drift). This is the contract test
// between the two sides: what the daemon actually sends must pass the API's ingestion schema.
const FIXTURES_DIR = new URL("../../../daemon-python/tests/fixtures/replays/", import.meta.url);
const FULL_PAYLOAD_FIXTURES = ["standard-battlefield-of-eternity"];

describe("daemon golden payloads", () => {
  for (const name of FULL_PAYLOAD_FIXTURES) {
    test(`${name} passes replayPayloadSchema`, () => {
      const raw = JSON.parse(readFileSync(new URL(`${name}.payload.json`, FIXTURES_DIR), "utf8"));
      const result = replayPayloadSchema.safeParse(raw);
      if (!result.success) {
        throw new Error(JSON.stringify(result.error.issues.slice(0, 10), null, 2));
      }
      expect(result.data.players).toHaveLength(10);
      expect(result.data.map).toBe("battlefield-of-eternity");
      expect(result.data.spatial).toBeDefined();
    });
  }
});
