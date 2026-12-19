// Which proof files to delete with some payments: each one's current proof and every proof it
// replaced (0041), less any file another payment still uses, now or in its own history (one cheque
// for several subjects). Pure, so it can be checked on its own (proofs.check.mjs).
export type ProofHistoryRow = { payment_id: number; old_path: string | null; new_path: string };
export function proofFilesToDelete(paymentIds: number[], payments: { id: number; proof_path?: string | null }[], history: ProofHistoryRow[]) {
  const gone = new Set(paymentIds);
  const pathsOf = (keep: boolean) => [
    ...payments.filter((payment) => gone.has(payment.id) === keep).map((payment) => payment.proof_path),
    ...history.filter((row) => gone.has(row.payment_id) === keep).flatMap((row) => [row.old_path, row.new_path]),
  ].filter((path): path is string => Boolean(path));
  const stillUsed = new Set(pathsOf(false));
  return [...new Set(pathsOf(true))].filter((path) => !stillUsed.has(path));
}
