import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { GitService } from "../src/services/gitService";
import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const TEST_ROOT = path.join(os.tmpdir(), "git-service-ref-test-" + Date.now());
let repoDir: string;
let git: GitService;

async function rawGit(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, windowsHide: true });
  return stdout.trimEnd();
}

describe("GitService.getFileAtRef", () => {
  beforeAll(async () => {
    git = new GitService();
    repoDir = path.join(TEST_ROOT, "repo");
    await fs.mkdir(path.join(repoDir, "schema"), { recursive: true });
    await rawGit(repoDir, "init", "-b", "main");
    await rawGit(repoDir, "config", "user.email", "test@relwave.dev");
    await rawGit(repoDir, "config", "user.name", "Test User");

    await fs.writeFile(
      path.join(repoDir, "schema", "schema.json"),
      JSON.stringify({ version: 2, rev: 1 }),
      "utf-8",
    );
    await rawGit(repoDir, "add", "schema/schema.json");
    await rawGit(repoDir, "commit", "-m", "v1");

    await fs.writeFile(
      path.join(repoDir, "schema", "schema.json"),
      JSON.stringify({ version: 2, rev: 2 }),
      "utf-8",
    );
    await rawGit(repoDir, "add", "schema/schema.json");
    await rawGit(repoDir, "commit", "-m", "v2");
  });

  afterAll(async () => {
    if (fsSync.existsSync(TEST_ROOT)) {
      await fs.rm(TEST_ROOT, { recursive: true, force: true });
    }
  });

  test("reads file contents at HEAD and HEAD~1", async () => {
    const headContent = await git.getFileAtRef(repoDir, "schema/schema.json", "HEAD");
    expect(headContent).not.toBeNull();
    expect(JSON.parse(headContent!).rev).toBe(2);

    const prevContent = await git.getFileAtRef(repoDir, "schema\\schema.json", "HEAD~1");
    expect(prevContent).not.toBeNull();
    expect(JSON.parse(prevContent!).rev).toBe(1);
  });

  test("returns null when file or ref does not exist", async () => {
    expect(await git.getFileAtRef(repoDir, "schema/missing.json", "HEAD")).toBeNull();
    expect(await git.getFileAtRef(repoDir, "schema/schema.json", "nonexistent-branch")).toBeNull();
  });

  test("rejects unsafe refs and paths", async () => {
    await expect(git.getFileAtRef(repoDir, "schema/schema.json", "-evil")).rejects.toThrow();
    await expect(git.getFileAtRef(repoDir, "schema/schema.json", "HEAD main")).rejects.toThrow();
    await expect(git.getFileAtRef(repoDir, "schema/schema.json", "HEAD..main")).rejects.toThrow();
    await expect(git.getFileAtRef(repoDir, "schema/schema.json", "HEAD\n")).rejects.toThrow();

    await expect(git.getFileAtRef(repoDir, "../secret.txt", "HEAD")).rejects.toThrow();
    await expect(git.getFileAtRef(repoDir, "/etc/passwd", "HEAD")).rejects.toThrow();
    await expect(git.getFileAtRef(repoDir, "C:\\Windows\\win.ini", "HEAD")).rejects.toThrow();
    await expect(git.getFileAtRef(repoDir, "schema/a\0b.json", "HEAD")).rejects.toThrow();
  });
});
