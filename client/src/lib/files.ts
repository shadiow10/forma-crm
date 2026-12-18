import { supabase } from "./supabase";

// The school's private bucket for student files (0003): documents, photos, payment proofs.
export const BUCKET = "student-documents";
export const MAX_FILE = 5 * 1024 * 1024;
export const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png"];

// Magic bytes for the three formats the bucket accepts. A file's real type is its first few bytes,
// not the Content-Type its uploader chose. ponytail: signature check only, no full parse — enough to
// stop a renamed executable; a genuinely malformed PDF is the PDF reader's problem, not ours.
const SIGNATURES: Record<string, string[]> = {
  "application/pdf": ["25504446"],              // %PDF
  "image/jpeg": ["ffd8ff"],                     // SOI marker
  "image/png": ["89504e470d0a1a0a"],            // PNG signature
};
export async function looksLikeItsType(file: File) {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const hex = [...head].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return (SIGNATURES[file.type] ?? []).some((signature) => hex.startsWith(signature));
}

// Why a file cannot be uploaded, or null when it can.
export async function fileProblem(file: File): Promise<"tooBig" | "badFormat" | "notThatType" | null> {
  if (file.size > MAX_FILE) return "tooBig";
  if (!FILE_TYPES.includes(file.type)) return "badFormat";
  return (await looksLikeItsType(file)) ? null : "notThatType";
}

// Payment proofs (0040) live under <school>/<student>/proof-…; the database checks that path.
export async function uploadProof(schoolId: number, studentId: number, file: File) {
  const path = `${schoolId}/${studentId}/proof-${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, file);
  return error ? { error: error.message } : { path };
}
export const removeFile = (path: string) => supabase.storage.from(BUCKET).remove([path]);
export async function openFile(path: string) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60);
  if (error || !data) return false;
  window.open(data.signedUrl, "_blank", "noopener");
  return true;
}
