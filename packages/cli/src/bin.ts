#!/usr/bin/env node
import { runOrbitGuardCli } from "./commands.js";

const result = await runOrbitGuardCli(process.argv.slice(2));
if (result.output.length > 0) {
  const stream = result.exitCode === 0 ? process.stdout : process.stderr;
  stream.write(`${result.output}\n`);
}
process.exitCode = result.exitCode;
