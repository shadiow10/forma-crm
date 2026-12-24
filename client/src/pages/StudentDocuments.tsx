import { useCallback, useEffect, useState } from "react";
import { label as labelOf, useAppT } from "../appCopy";
import { ShowMore } from "../appUI";
import { friendlyError, useData } from "../data";
import { BUCKET, fileProblem, openFile, removeFile } from "../lib/files";
import { supabase } from "../lib/supabase";
import { Badge, EmptyState, Icon, formatDate } from "../ui";

type DocumentRow = { id: number; type: string; file_path: string; status: "Validé" | "À vérifier"; created_at: string };
// Stored values, shown through the copy.
const DOCUMENT_TYPES = ["Carte d'identité", "Photo d'identité", "Diplôme / justificatif", "Contrat", "Autre"];

// A student's scanned papers: the office adds and checks them, only the director deletes (0044).
export function StudentDocuments({ studentId }: { studentId: number }) {
  const t = useAppT();
  const f = t.student;
  const { school, notify, blocked, ask, isDirector } = useData();
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [type, setType] = useState(DOCUMENT_TYPES[0]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const { data, error } = await supabase.from("student_documents").select("id, type, file_path, status, created_at").eq("student_id", studentId).order("created_at", { ascending: false });
    if (error) return notify(friendlyError(error, t.errors), true); // what is on screen stays
    setDocuments((data ?? []) as DocumentRow[]);
  }, [studentId, notify, t]);
  useEffect(() => { void load(); }, [load]);

  const upload = async (file: File | undefined) => {
    if (!file || blocked()) return;
    const problem = await fileProblem(file);
    if (problem) return notify(f[problem], true);
    setBusy(true);
    // The bucket only takes plain names (0037).
    const path = `${school.id}/${studentId}/${Date.now()}-${file.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.-]+/g, "_").slice(-60)}`;
    const stored = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type });
    if (stored.error) { setBusy(false); return notify(f.uploadFailed(stored.error.message), true); }
    const { error } = await supabase.from("student_documents").insert({ school_id: school.id, student_id: studentId, type, file_path: path });
    if (error) await removeFile(path);
    setBusy(false);
    notify(error ? friendlyError(error, t.errors) : f.docAdded, Boolean(error));
    void load();
  };
  const toggle = async (doc: DocumentRow) => {
    if (blocked()) return;
    const { error } = await supabase.from("student_documents").update({ status: doc.status === "Validé" ? "À vérifier" : "Validé" }).eq("id", doc.id);
    if (error) notify(friendlyError(error, t.errors), true);
    void load();
  };
  const remove = async (doc: DocumentRow) => {
    if (blocked() || !(await ask({ title: f.deleteDocTitle, text: f.deleteDocText(labelOf(t.v.docType, doc.type)), confirmLabel: t.common.del, danger: true }))) return;
    const { error } = await supabase.from("student_documents").delete().eq("id", doc.id);
    if (!error) await removeFile(doc.file_path);
    notify(error ? friendlyError(error, t.errors) : f.docDeleted, Boolean(error));
    void load();
  };

  return <div className="drawer-section profile-section">
    <div className="drawer-section-head"><div><h4>{f.documents}</h4><span className="section-caption">{f.documentsCaption}</span></div>
      <div className="doc-upload">
        <select className="compact-select" aria-label={f.docType} value={type} onChange={(event) => setType(event.target.value)}>{DOCUMENT_TYPES.map((item) => <option key={item} value={item}>{labelOf(t.v.docType, item)}</option>)}</select>
        <label className="button upload-button"><Icon name="upload" size={15} />{busy ? f.uploading : t.common.add}<input type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={busy} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = ""; }} /></label>
      </div>
    </div>
    {documents.length ? <ShowMore items={documents}>{(list) => <div className="document-list">{list.map((doc) => <div className="document-row" key={doc.id}>
      <span className="document-icon"><Icon name="file" size={16} /></span>
      <div><strong>{labelOf(t.v.docType, doc.type)}</strong><span>{doc.file_path.split("/").pop()?.replace(/^\d+-/, "")}{f.addedOn(formatDate(doc.created_at))}</span></div>
      <button type="button" className="badge-button" onClick={() => { void toggle(doc); }} title={f.changeStatus}><Badge tone={doc.status === "Validé" ? "success" : "warning"}>{labelOf(t.v.status, doc.status)}</Badge></button>
      <button type="button" className="text-button" onClick={async () => { if (!(await openFile(doc.file_path))) notify(f.docMissing, true); }}>{f.view}</button>
      {isDirector && <button type="button" className="row-menu" onClick={() => { void remove(doc); }} aria-label={t.common.del} title={t.common.del}><Icon name="trash" size={15} /></button>}
    </div>)}</div>}</ShowMore> : <EmptyState title={f.emptyDocuments} text={f.emptyDocumentsText} />}
  </div>;
}
