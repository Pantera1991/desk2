import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { fileThere, wholeFile } from "./fileThere";

afterEach(() => vi.restoreAllMocks());

it("says that a file is new only when that is sure", async () => {
  const dir = vi.spyOn(api, "projectDir").mockResolvedValue(["src/a.ts", "src/B.ts", "src/lib/"]);
  expect(await fileThere("/p/src/a.ts", "/p")).toBe(true);
  expect(dir).toHaveBeenLastCalledWith("/p", "src");
  expect(await fileThere("src/a.ts", "/p/")).toBe(true);
  expect(await fileThere("c:\\p\\src\\a.ts", "C:\\p")).toBe(true);
  expect(dir).toHaveBeenLastCalledWith("C:\\p", "src");
  expect(await fileThere("/p/src/new.ts", "/p")).toBe(false);
  expect(await fileThere("/p/src/b.ts", "/p")).toBeNull();
  dir.mockRejectedValue("src/new: No such file or directory (os error 2)");
  expect(await fileThere("/p/src/new/a.ts", "/p")).toBe(false);
  dir.mockRejectedValue("Permission denied (os error 13)");
  expect(await fileThere("/p/src/a.ts", "/p")).toBeNull();
});

it("looks only into the folder of the conversation, never at another computer", async () => {
  const dir = vi.spyOn(api, "projectDir").mockResolvedValue([]);
  for (const [path, cwd] of [
    ["\\\\host\\share\\a.ts", "C:\\p"], ["//host/share/a.ts", "/p"], ["\\\\?\\UNC\\host\\share\\a.ts", "C:\\p"], ["\\\\.\\pipe\\a", "C:\\p"],
    ["a.ts", "\\\\host\\share"], ["//host/share/a.ts", "//host/share"], ["a.ts", ""], ["a.ts", "p"],
    ["/etc/hosts", "/p"], ["/pq/a.ts", "/p"], ["../a.ts", "/p"], ["/p/../a.ts", "/p"], ["/p//host/a.ts", "/p"], ["D:a.ts", "C:\\p"], ["x/D:/a.ts", "C:\\p"],
  ]) expect(await fileThere(path, cwd), `${path} in ${cwd}`).toBeNull();
  expect(dir).not.toHaveBeenCalled();
});

it("knows which request writes a whole file", () => {
  expect(wholeFile("Write", '{"file_path":"a.ts","content":""}')).toBe("a.ts");
  expect(wholeFile("Edit", '{"file_path":"a.ts","old_string":"a","new_string":"b"}')).toBeNull();
  expect(wholeFile("Write", "null")).toBeNull();
});
