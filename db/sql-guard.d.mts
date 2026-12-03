/** Types for `sql-guard.mjs`, so the test can import it under `strict`. */
export function transactionControl(sql: string): { line: number; statement: string }[];
