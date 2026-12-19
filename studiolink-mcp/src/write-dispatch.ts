/**
 * Enforce durable approval auditing immediately before dispatching a write.
 * If audit persistence fails, dispatch is never invoked.
 */
export async function dispatchWithRequiredAudit<T>(
  readOnly: boolean,
  writeApprovalAudit: () => Promise<void>,
  dispatch: () => Promise<T>
): Promise<T> {
  if (!readOnly) await writeApprovalAudit();
  return dispatch();
}
