import { resolve } from "node:path";
import type { AbsolutePath } from "./types.ts";

/**
 * Resolves a tool-supplied path against the session cwd.
 *
 * @param cwd Absolute session working directory.
 * @param rawPath Path as the model sent it; relative paths resolve from `cwd`.
 * @returns The resolved absolute path, branded so raw strings cannot reach fs calls.
 * @throws Never: `resolve` tolerates empty and malformed input by design.
 */
export function asAbsolutePath(cwd: string, rawPath: string): AbsolutePath {
    return resolve(cwd, rawPath) as AbsolutePath;
}
