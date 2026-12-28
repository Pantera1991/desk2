import os from "node:os";

/**
 * Cap local Vitest worker processes on 12+ core developer machines so concurrent
 * agent/editor sessions don't fight over CPU and RAM.
 *
 * Precedence:
 * 1. CLI `--maxWorkers` (handled by Vitest itself, always wins over config)
 * 2. `VITEST_MAX_WORKERS` env var (always wins over the local default and CI)
 * 3. `CI` env var (unchanged: omit `maxWorkers`, letting Vitest use its default)
 * 4. Local machine with >= 12 logical cores: cap at 4 workers.
 */
export function resolveVitestMaxWorkers(
  env = process.env,
  cores = os.availableParallelism(),
) {
  const explicit = env.VITEST_MAX_WORKERS?.trim();
  if (explicit) {
    return /^\d+$/.test(explicit) ? Number(explicit) : explicit;
  }
  if (env.CI) return undefined;
  return cores >= 12 ? 4 : undefined;
}

export function vitestWorkerLimit(
  env = process.env,
  cores = os.availableParallelism(),
) {
  const maxWorkers = resolveVitestMaxWorkers(env, cores);
  return maxWorkers === undefined ? {} : { maxWorkers };
}
