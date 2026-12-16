#!/usr/bin/env node
import { runOrbitGuardCli } from "./commands.js";

const argv = process.argv.slice(2);
const isJsonMode = argv.includes("--json");
const result = await runOrbitGuardCli(argv);
if (result.output.length > 0) {
  const stream =
    result.exitCode === 0 || isJsonMode ? process.stdout : process.stderr;
  stream.write(`${result.output}\n`);
}
process.exitCode = result.exitCode;
