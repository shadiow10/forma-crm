// node client/src/lib/proofs.check.mjs — checks which proof files go with a deleted payment.
import assert from "node:assert/strict";
import { proofFilesToDelete } from "./proofs.ts";

const payments = [{ id: 1, proof_path: "a" }, { id: 2, proof_path: "shared" }, { id: 3, proof_path: "shared" }, { id: 4, proof_path: null }];
const history = [{ payment_id: 1, old_path: "a-old", new_path: "a" }, { payment_id: 1, old_path: null, new_path: "a-old" }, { payment_id: 3, old_path: "b-old", new_path: "shared" }];
assert.deepEqual(proofFilesToDelete([1], payments, history).sort(), ["a", "a-old"], "current and replaced proofs go");
assert.deepEqual(proofFilesToDelete([2], payments, history), [], "a proof another payment uses stays");
assert.deepEqual(proofFilesToDelete([3], payments, history), ["b-old"], "only the file no one else uses goes");
assert.deepEqual(proofFilesToDelete([2, 3], payments, history).sort(), ["b-old", "shared"], "both sharers gone: the shared file goes");
assert.deepEqual(proofFilesToDelete([4], payments, history), [], "no proof, nothing to delete");
console.log("proofs: ok");
