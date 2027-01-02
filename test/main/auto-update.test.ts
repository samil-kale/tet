import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { findRoot, readPending } from "../../src/main/update/auto-update";
import { PLATFORM } from "../../src/main/util/host-platform";
import { preparedRoot, rootExecutable, rootIn } from "../../src/shared/release";
import { tempDir } from "../helpers";

function writeExecutable(root: string): void {
  const executable = rootExecutable(root, PLATFORM);
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, "");
}

describe("the install root inside an unpacked archive", () => {
  /** An archive's entry holding the root executable, as the platform lays it out. */
  function installAt(entry: string): string {
    const root = rootIn(entry, PLATFORM);
    writeExecutable(root);
    return root;
  }

  it("is found at the archive's top, or one folder down", () => {
    const top = tempDir("tet-unpacked-");
    assert.equal(findRoot(top), undefined, "an empty archive holds none");
    const root = installAt(top);
    assert.equal(findRoot(top), root);

    const nested = tempDir("tet-unpacked-");
    const inner = installAt(path.join(nested, "TET-1.2.3"));
    assert.equal(findRoot(nested), inner);
  });

  it("is not found where no executable lies", () => {
    const dir = tempDir("tet-unpacked-");
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, "docs", "README"), "");
    assert.equal(findRoot(dir), undefined);
  });
});

describe("the update an earlier session left ready", () => {
  /** `1.3.0` unpacked and copied beside the install, as `pending.json` names it. */
  function staged(): { file: string; root: string; installed: string } {
    const dir = tempDir("tet-pending-");
    const file = path.join(dir, "pending.json");
    const root = path.join(dir, "1.3.0");
    const installed = path.join(dir, "TET");
    writeExecutable(root);
    writeExecutable(preparedRoot(installed));
    fs.writeFileSync(file, JSON.stringify({ version: "1.3.0", root }));
    return { file, root, installed };
  }

  it("is found while both its folders are there", () => {
    const { file, root, installed } = staged();
    assert.deepEqual(readPending(file, installed, "1.2.9"), { version: "1.3.0", root });
  });

  it("is none where the running version is as new", () => {
    const { file, installed } = staged();
    assert.equal(readPending(file, installed, "1.3.0"), undefined);
    assert.equal(readPending(file, installed, "1.4.0"), undefined);
  });

  it("is none where a folder of it is gone", () => {
    const unpacked = staged();
    fs.rmSync(unpacked.root, { recursive: true });
    assert.equal(readPending(unpacked.file, unpacked.installed, "1.2.9"), undefined);
    const copied = staged();
    fs.rmSync(preparedRoot(copied.installed), { recursive: true });
    assert.equal(readPending(copied.file, copied.installed, "1.2.9"), undefined);
  });

  it("is none where the file is missing or broken", () => {
    const { file, root, installed } = staged();
    for (const broken of ["", "[]", JSON.stringify({ version: "1.3.0" }), JSON.stringify({ version: "next", root })]) {
      fs.writeFileSync(file, broken);
      assert.equal(readPending(file, installed, "1.2.9"), undefined, broken);
    }
    fs.rmSync(file);
    assert.equal(readPending(file, installed, "1.2.9"), undefined);
  });
});
