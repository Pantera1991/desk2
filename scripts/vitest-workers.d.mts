export function resolveVitestMaxWorkers(
  env?: NodeJS.ProcessEnv,
  cores?: number,
): number | string | undefined;

export function vitestWorkerLimit(
  env?: NodeJS.ProcessEnv,
  cores?: number,
): { maxWorkers?: number | string };
