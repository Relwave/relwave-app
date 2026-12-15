import { describe, expect, test } from "@jest/globals";
import {
  GENERATED_END,
  GENERATED_START,
  buildNoteContent,
  parseFrontmatter,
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

    const manuallyEdited = built.content.replace("| id | uuid |", "| id | bigint | <!-- manual -->");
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
});
