import { describe, expect, test } from "@jest/globals";
import {
  GENERATED_END,
  GENERATED_START,
  buildNoteContent,
  parseFrontmatter,
  parseFrontmatterObject,
  sha256,
  spliceGeneratedSection,
} from "../../src/services/obsidian/frontmatter";

describe("frontmatter & generated section splicing", () => {
  const baseFrontmatter = {
    type: "relwave-table",
    "relwave-db-id": "db-1",
    "relwave-object-id": "public.users",
    schema: "public",
    engine: "PostgreSQL",
    "managed-by": "RelWave",
  };

  test("buildNoteContent produces valid YAML frontmatter, markers, and Personal Notes", () => {
    const built = buildNoteContent({
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: "## Columns\n\n| Column | Type |\n|---|---|\n| id | uuid |",
    });

    expect(built.content).toContain("---\ntype: relwave-table\n");
    expect(built.content).toContain("# users");
    expect(built.content).toContain(GENERATED_START);
    expect(built.content).toContain(GENERATED_END);
    expect(built.content).toContain("## Personal Notes");
    expect(built.generatedHash).toBe(
      sha256("## Columns\n\n| Column | Type |\n|---|---|\n| id | uuid |"),
    );

    const parsed = parseFrontmatter(built.content);
    expect(parsed.rawFrontmatter).toContain("relwave-db-id: db-1");
    expect(parsed.body).toContain("# users");
  });

  test("spliceGeneratedSection returns unchanged when content and frontmatter match", () => {
    const body = "## Columns\n\n| id | uuid |";
    const built = buildNoteContent({
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: body,
    });

    const spliced = spliceGeneratedSection({
      existingContent: built.content,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: body,
      expectedHash: built.generatedHash,
    });

    expect(spliced.status).toBe("unchanged");
  });

  test("spliceGeneratedSection updates generated block while preserving user-authored notes", () => {
    const initialBody = "## Columns\n\n| id | uuid |";
    const built = buildNoteContent({
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
      personalNotes: "Owned by Identity team.\n\n- Check GDPR retention policy.",
    });

    const updatedBody = "## Columns\n\n| id | uuid |\n| email | text |";
    const spliced = spliceGeneratedSection({
      existingContent: built.content,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: updatedBody,
      expectedHash: built.generatedHash,
    });

    expect(spliced.status).toBe("updated");
    expect(spliced.content).toContain("| email | text |");
    expect(spliced.content).toContain("Owned by Identity team.");
    expect(spliced.content).toContain("- Check GDPR retention policy.");
  });

  test("spliceGeneratedSection detects conflict when markers are missing", () => {
    const spliced = spliceGeneratedSection({
      existingContent: "# users\n\nUser rewrote the whole file.",
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: "## Columns\n\n| id | uuid |",
    });

    expect(spliced.status).toBe("conflict");
    expect(spliced.reason).toMatch(/missing/i);
  });

  test("spliceGeneratedSection detects manual edits inside generated block against expectedHash", () => {
    const initialBody = "## Columns\n\n| id | uuid |";
    const built = buildNoteContent({
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
    });

    const manuallyEdited = built.content.replace(
      "| id | uuid |",
      "| id | bigint | <!-- manual -->",
    );
    const newBody = "## Columns\n\n| id | uuid |\n| created_at | timestamptz |";

    const conflictResult = spliceGeneratedSection({
      existingContent: manuallyEdited,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: newBody,
      expectedHash: built.generatedHash,
    });

    expect(conflictResult.status).toBe("conflict");
    expect(conflictResult.reason).toMatch(/modified outside/i);

    const overwriteResult = spliceGeneratedSection({
      existingContent: manuallyEdited,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: newBody,
      expectedHash: built.generatedHash,
      overwriteConflicts: true,
    });

    expect(overwriteResult.status).toBe("updated");
    expect(overwriteResult.content).toContain("| created_at | timestamptz |");
    expect(overwriteResult.content).not.toContain("<!-- manual -->");
  });

  test("spliceGeneratedSection preserves user-defined frontmatter keys on update, frontmatter-only change, and overwrite", () => {
    const initialBody = "## Columns\n\n| id | uuid |";
    const built = buildNoteContent({
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
    });

    const withUserFm = built.content.replace(
      "managed-by: RelWave\n---",
      "managed-by: RelWave\nowner: platform-team\ntags:\n  - core\n  - pii\n---",
    );

    // 1. Body update preserves user-defined keys
    const bodyUpdated = spliceGeneratedSection({
      existingContent: withUserFm,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: "## Columns\n\n| id | uuid |\n| email | text |",
      expectedHash: built.generatedHash,
    });
    expect(bodyUpdated.status).toBe("updated");
    expect(bodyUpdated.content).toContain("owner: platform-team");
    expect(bodyUpdated.content).toContain("tags:\n  - core\n  - pii");

    // 2. Body unchanged, RelWave-owned frontmatter key updated -> preserves user keys
    const fmUpdated = spliceGeneratedSection({
      existingContent: withUserFm,
      frontmatter: { ...baseFrontmatter, schema: "auth" },
      title: "users",
      generatedBody: initialBody,
      expectedHash: built.generatedHash,
    });
    expect(fmUpdated.status).toBe("updated");
    expect(fmUpdated.content).toContain("schema: auth");
    expect(fmUpdated.content).toContain("owner: platform-team");
    expect(fmUpdated.content).toContain("tags:\n  - core\n  - pii");

    // 3. Overwrite branch (missing markers + overwriteConflicts: true) preserves user keys
    const noMarkersWithUserFm = [
      "---",
      "type: relwave-table",
      "owner: data-eng",
      "tags:",
      "  - legacy",
      "---",
      "",
      "# users",
      "",
      "Custom notes without markers.",
    ].join("\n");

    const overwritten = spliceGeneratedSection({
      existingContent: noMarkersWithUserFm,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
      overwriteConflicts: true,
    });
    expect(overwritten.status).toBe("updated");
    expect(overwritten.content).toContain("owner: data-eng");
    expect(overwritten.content).toContain("tags:\n  - legacy");
    expect(overwritten.content).toContain("relwave-db-id: db-1");
  });

  test("parseFrontmatterObject decodes quoted escapes in a single pass", () => {
    const raw = [
      "---",
      'win-path: "C:\\\\new"',
      'multiline: "line1\\nline2"',
      'quoted: "say \\"hi\\""',
      "---",
    ].join("\n");

    const parsed = parseFrontmatterObject(raw);
    expect(parsed["win-path"]).toBe("C:\\new");
    expect(parsed.multiline).toBe("line1\nline2");
    expect(parsed.quoted).toBe('say "hi"');
  });

  test("parseFrontmatterObject preserves commas inside quoted inline YAML list items", () => {
    const raw = [
      "---",
      'regions: [a, "Sales, West", "Sales East", "Quote: \\"x, y\\"", \'Single, Item\']',
      "---",
    ].join("\n");

    const parsed = parseFrontmatterObject(raw);
    expect(parsed.regions).toEqual([
      "a",
      "Sales, West",
      "Sales East",
      'Quote: "x, y"',
      "Single, Item",
    ]);
  });

  test("parseFrontmatterObject does not open quotes on mid-token apostrophes", () => {
    const raw = ["---", "aliases: [don't, x]", "---"].join("\n");
    const parsed = parseFrontmatterObject(raw);
    expect(parsed.aliases).toEqual(["don't", "x"]);
  });

  test("spliceGeneratedSection preserves keys with spaces and nested YAML mappings verbatim", () => {
    const initialBody = "## Columns\n\n| id | uuid |";
    const built = buildNoteContent({
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
    });

    const customYaml = [
      "project owner: Alice",
      "custom config:",
      "  tier: gold",
      "  retries: 3",
      "  team:",
      "    lead: Bob",
      "    channels:",
      "      - '#identity'",
      "      - '#oncall'",
    ].join("\n");

    const withCustomFm = built.content.replace(
      "managed-by: RelWave\n---",
      `managed-by: RelWave\n${customYaml}\n---`,
    );

    // 1. Unchanged generated body and RelWave frontmatter -> returns unchanged
    const unchanged = spliceGeneratedSection({
      existingContent: withCustomFm,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
      expectedHash: built.generatedHash,
    });
    expect(unchanged.status).toBe("unchanged");

    // 2. Normal update preserves custom YAML verbatim
    const updated = spliceGeneratedSection({
      existingContent: withCustomFm,
      frontmatter: { ...baseFrontmatter, schema: "auth" },
      title: "users",
      generatedBody: "## Columns\n\n| id | uuid |\n| email | text |",
      expectedHash: built.generatedHash,
    });
    expect(updated.status).toBe("updated");
    expect(updated.content).toContain("schema: auth");
    expect(updated.content).toContain(customYaml);

    // 3. Overwrite conflicts branch (missing markers) preserves custom YAML verbatim
    const noMarkersWithCustomFm = [
      "---",
      "type: relwave-table",
      customYaml,
      "---",
      "",
      "# users",
      "",
      "Hand-written notes.",
    ].join("\n");

    const overwritten = spliceGeneratedSection({
      existingContent: noMarkersWithCustomFm,
      frontmatter: baseFrontmatter,
      title: "users",
      generatedBody: initialBody,
      overwriteConflicts: true,
    });
    expect(overwritten.status).toBe("updated");
    expect(overwritten.content).toContain(customYaml);
    expect(overwritten.content).toContain("Hand-written notes.");
    expect(overwritten.content).toContain("relwave-db-id: db-1");

    // 4. parseFrontmatterObject still parses keys with spaces cleanly
    const parsed = parseFrontmatterObject(parseFrontmatter(withCustomFm).rawFrontmatter);
    expect(parsed["project owner"]).toBe("Alice");
    expect(parsed.schema).toBe("public");
  });
});
