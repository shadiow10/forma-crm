import { useCallback, useEffect, useState } from "react";
import { useAppT } from "../appCopy";
import { ConfirmDialog, FormModal, useShowMore } from "../appUI";
import type { Question } from "../appUI";
import { signOut } from "../auth";
import { friendlyError, subscriptionOf } from "../data";
import { LangPicker, usePage } from "../i18n";
import { EXTRA_PACKS, PLANS } from "../lib/plans";
import { matches } from "../lib/search";
import { supabase } from "../lib/supabase";
import { AuthShell } from "../Login";
import { Badge, BrandMark, Button, EmptyState, Icon, MetricCard, PageHeader, Panel, RecordCard, RecordList, formatDate, formatDateTime } from "../ui";
import type { Tone } from "../ui";
import { useTeamCopy } from "./teamCopy";

// The Classtra team's page: what was done by hand in the Supabase dashboard (orders, student packs,
// schools' requests, subscriptions). It only calls the team_* functions listed in
// BACKEND-POUR-ISLEM.md; each one checks on the server that the caller is on the team. Hiding the
// page protects nothing by itself, so without those functions it simply stays closed.
type Order = {
  id: number; created_at: string; school_name: string; school_type: string | null; wilaya: string; director_name: string; email: string; phone: string;
  billing: string; extra_students: number; extra_on_quote: boolean; status: string; notes: string | null; school_id: number | null; renews_school_id: number | null;
};
type Pack = { id: number; created_at: string; school_id: number; pack: number | null; on_quote: boolean; status: string };
type Request = { id: number; created_at: string; school_id: number; kind: string; status: string; note: string | null };
type School = {
  id: number; name: string; billing: string | null; paid_until: string | null; delete_after: string | null; student_limit: number | null; students: number;
  director_name: string | null; email: string | null; phone: string | null;
};
type Overview = { orders: Order[]; packs: Pack[]; requests: Request[]; schools: School[] };
type Tab = "orders" | "packs" | "requests" | "schools";
type Notice = { text: string; warning: boolean };

const TABS: Tab[] = ["orders", "packs", "requests", "schools"];
const toneOf = (status: string): Tone => (status === "nouveau" ? "warning" : status === "contacté" ? "info" : status === "annulé" ? "neutral" : "success");
const STATE_TONE: Record<string, Tone> = { none: "neutral", active: "success", trial: "info", grace: "warning", frozen: "danger", deleting: "danger" };
const orderCode = (id: number) => `CMD-${String(id).padStart(5, "0")}`;
const isWaiting = (order: Order) => order.status === "nouveau" || order.status === "contacté";
const notOpened = (order: Order) => order.status === "payé" && order.school_id === null;
const priceOf = (order: Order) => (PLANS.find((plan) => plan.id === order.billing)?.price ?? 0) + (EXTRA_PACKS.find((pack) => pack.students === order.extra_students)?.price ?? 0);
const stateOf = (school: School) => (school.delete_after ? "deleting" : subscriptionOf(school.paid_until, school.billing).state);
// To chase: a week before the end, during the grace days, and once read-only.
const toChase = (school: School) => {
  if (school.delete_after) return true;
  const now = subscriptionOf(school.paid_until, school.billing);
  return now.state === "grace" || now.state === "frozen" || ((now.state === "active" || now.state === "trial") && now.daysLeft <= 7);
};

export default function Team({ email }: { email: string }) {
  const c = useTeamCopy();
  const errors = useAppT().errors;
  const [state, setState] = useState<"loading" | "denied" | "failed" | "ready">("loading");
  const [data, setData] = useState<Overview | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const load = useCallback(async () => {
    const access = await supabase.rpc("is_classtra_team");
    // PGRST202: the function is not in the database yet, so nobody is on the team.
    if (access.error && access.error.code !== "PGRST202") { setState((now) => (now === "ready" ? now : "failed")); return false; }
    if (access.data !== true) { setState("denied"); setData(null); return false; }
    const { data: rows, error } = await supabase.rpc("team_overview");
    if (error || !rows) { setState((now) => (now === "ready" ? now : "failed")); return false; }
    setData(rows as Overview);
    setState("ready");
    return true;
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { document.title = `${c.space} · Classtra`; }, [c]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.warning ? 9000 : 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Every action goes through one team_* function, then the lists are read again.
  const run = async (name: string, args: Record<string, unknown>, done: string | ((result: unknown) => string)) => {
    const { data: result, error } = await supabase.rpc(name, args);
    if (error) { setNotice({ text: friendlyError(error, errors), warning: true }); void load(); return false; }
    const fresh = await load();
    setNotice(fresh ? { text: typeof done === "string" ? done : done(result), warning: false } : { text: errors.network, warning: true });
    return true;
  };

  if (state !== "ready" || !data) return <AuthShell>
    <h1>{state === "loading" ? c.space : state === "denied" ? c.deniedTitle : c.failTitle}</h1>
    <p className="auth-muted" role="status">{state === "loading" ? c.loading : state === "denied" ? c.deniedText(email) : errors.network}</p>
    {state === "failed" && <button className="button auth-submit" onClick={() => { setState("loading"); void load(); }}>{errors.retry}</button>}
    {state === "denied" && <button className="button auth-submit" onClick={() => { window.location.href = "/"; }}>{c.back}</button>}
    <p className="auth-muted auth-foot"><button className="text-button" onClick={() => { void signOut(); }}>{c.signOut}</button></p>
  </AuthShell>;
  return <TeamPage email={email} data={data} run={run} reload={load} notice={notice} clearNotice={() => setNotice(null)} />;
}

function TeamPage({ email, data, run, reload, notice, clearNotice }: {
  email: string; data: Overview; run: (name: string, args: Record<string, unknown>, done: string | ((result: unknown) => string)) => Promise<boolean>;
  reload: () => Promise<boolean>; notice: Notice | null; clearNotice: () => void;
}) {
  const c = useTeamCopy();
  const page = usePage();
  const close = useAppT().common.close;
  const [tab, setTab] = useState<Tab>("orders");
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<{ ask: Question; yes: () => Promise<unknown> } | null>(null);
  const [noteFor, setNoteFor] = useState<Order | null>(null);
  const [quoteFor, setQuoteFor] = useState<Pack | null>(null);
  const [extending, setExtending] = useState<School | null>(null);

  const schoolOf = (id: number) => data.schools.find((school) => school.id === id);
  const nameOf = (id: number) => schoolOf(id)?.name ?? `#${id}`;
  // One action at a time: a double click must not mark two things paid.
  const act = async (work: () => Promise<unknown>) => { if (busy) return; setBusy(true); try { await work(); } finally { setBusy(false); } };
  const confirm = (ask: Question, yes: () => Promise<unknown>) => setQuestion({ ask, yes });

  const waiting = {
    orders: data.orders.filter((order) => isWaiting(order) || notOpened(order)),
    packs: data.packs.filter((pack) => pack.status === "nouveau"),
    requests: data.requests.filter((request) => request.status === "nouveau"),
    schools: data.schools.filter(toChase),
  };
  const found = (schoolId: number | null, ...texts: (string | null)[]) => {
    const school = schoolId === null ? undefined : schoolOf(schoolId);
    return matches(query, ...texts, school?.name, school?.director_name, school?.email, school?.phone);
  };
  const orders = (all ? data.orders : waiting.orders).filter((order) => found(null, order.school_name, order.director_name, order.email, order.phone, order.wilaya, orderCode(order.id)));
  const packs = (all ? data.packs : waiting.packs).filter((pack) => found(pack.school_id));
  const requests = (all ? data.requests : waiting.requests).filter((request) => found(request.school_id, request.note));
  const schools = (all ? data.schools : waiting.schools).filter((school) => found(school.id));

  const setOrder = (order: Order, status: string) => run("team_set_order_status", { p_order_id: order.id, p_status: status }, c.saved);
  const contact = (phone: string | null, mail: string | null) => <span dir="ltr">
    {phone && <a href={`tel:${phone}`}>{phone}</a>}{phone && mail && " · "}{mail && <a href={`mailto:${mail}`}>{mail}</a>}
  </span>;

  const orderCard = (order: Order) => {
    const price = priceOf(order);
    return <RecordCard key={order.id} title={order.school_name}
      status={<Badge tone={notOpened(order) ? "danger" : toneOf(order.status)} dot>{c.status[order.status] ?? order.status}</Badge>}
      lines={[
        <span key="what">{orderCode(order.id)} · {order.renews_school_id ? c.renewal : c.newSchool} · {c.billing[order.billing] ?? order.billing}{order.extra_students > 0 ? ` ${c.extra(order.extra_students)}` : ""}{order.extra_on_quote ? ` + ${c.quote}` : ""}{price > 0 && order.billing !== "trial" ? ` · ${price.toLocaleString("fr-FR").replace(/\s/g, " ")} ${c.currency}` : ""}</span>,
        <span key="who">{order.director_name} · {order.wilaya}{order.school_type ? ` · ${order.school_type}` : ""}</span>,
        contact(order.phone, order.email),
        <span key="when">{c.receivedOn(formatDateTime(order.created_at))}</span>,
        order.notes && <span key="note"><strong>{c.note} :</strong> {order.notes}</span>,
        notOpened(order) && <span key="stuck" className="text-danger">{c.notOpened}</span>,
      ]}
      actions={<>
        {isWaiting(order) && <Button small icon="check" disabled={busy} onClick={() => confirm({ title: c.paidTitle(order.school_name), text: order.renews_school_id ? c.paidRenew : c.paidOpen, confirmLabel: c.paid, icon: "wallet" }, () => setOrder(order, "payé"))}>{c.paid}</Button>}
        {order.status === "nouveau" && <Button small variant="outline" disabled={busy} onClick={() => { void act(() => setOrder(order, "contacté")); }}>{c.contacted}</Button>}
        <Button small variant="outline" icon="edit" disabled={busy} onClick={() => setNoteFor(order)}>{c.note}</Button>
        {isWaiting(order) && <Button small variant="outline" icon="close" disabled={busy} onClick={() => confirm({ title: c.cancelTitle(order.school_name), text: c.cancelText, confirmLabel: c.yesCancel, danger: true, icon: "close" }, () => setOrder(order, "annulé"))}>{c.cancelOrder}</Button>}
      </>} />;
  };

  const packCard = (pack: Pack) => <RecordCard key={pack.id} title={nameOf(pack.school_id)}
    status={<Badge tone={toneOf(pack.status)} dot>{c.status[pack.status] ?? pack.status}</Badge>}
    lines={[
      pack.pack === null ? c.packQuote : c.pack(pack.pack), c.packLimit(schoolOf(pack.school_id)?.student_limit ?? "—"),
      contact(schoolOf(pack.school_id)?.phone ?? null, schoolOf(pack.school_id)?.email ?? null), c.askedOn(formatDateTime(pack.created_at)),
    ]}
    actions={pack.status === "nouveau" && <>
      <Button small icon="check" disabled={busy} onClick={() => pack.pack === null ? setQuoteFor(pack)
        : confirm({ title: c.packTitle(nameOf(pack.school_id)), text: c.packConfirm(pack.pack), confirmLabel: c.packPaid, icon: "wallet" }, () => run("team_set_pack_status", { p_pack_id: pack.id, p_status: "payé", p_students: null }, c.saved))}>{c.packPaid}</Button>
      <Button small variant="outline" icon="close" disabled={busy} onClick={() => confirm({ title: c.cancelTitle(nameOf(pack.school_id)), text: c.cancelText, confirmLabel: c.yesCancel, danger: true, icon: "close" }, () => run("team_set_pack_status", { p_pack_id: pack.id, p_status: "annulé", p_students: null }, c.saved))}>{c.cancelOrder}</Button>
    </>} />;

  const requestCard = (request: Request) => {
    const name = nameOf(request.school_id);
    const closing = request.kind === "close_school";
    return <RecordCard key={request.id} title={name}
      status={<Badge tone={toneOf(request.status)} dot>{c.status[request.status] ?? request.status}</Badge>}
      lines={[c.kind[request.kind] ?? request.kind, contact(schoolOf(request.school_id)?.phone ?? null, schoolOf(request.school_id)?.email ?? null), c.askedOn(formatDateTime(request.created_at)), request.note]}
      actions={request.status === "nouveau" && <>
        <Button small variant={closing ? "danger" : "primary"} icon={closing ? "trash" : "check"} disabled={busy}
          onClick={() => confirm(closing ? { title: c.closeTitle(name), text: c.closeText, confirmLabel: c.closeYes, danger: true } : { title: c.copyTitle(name), text: c.copyText, confirmLabel: c.done, icon: "check" },
            () => run("team_set_request_status", { p_request_id: request.id, p_status: "fait" }, c.saved))}>{closing ? c.closeYes : c.done}</Button>
        <Button small variant="outline" icon="close" disabled={busy} onClick={() => confirm({ title: c.cancelTitle(name), text: c.cancelText, confirmLabel: c.yesCancel, danger: true, icon: "close" }, () => run("team_set_request_status", { p_request_id: request.id, p_status: "annulé" }, c.saved))}>{c.cancelOrder}</Button>
      </>} />;
  };

  const schoolCard = (school: School) => {
    const now = stateOf(school);
    return <RecordCard key={school.id} title={school.name} status={<Badge tone={STATE_TONE[now]} dot>{c.state[now]}</Badge>}
      lines={[
        school.delete_after ? <span key="end" className="text-danger">{c.deleteOn(formatDate(school.delete_after, "long"))}</span>
          : school.paid_until && (school.billing === "trial" ? c.trialUntil : c.until)(formatDate(school.paid_until, "long")),
        c.students(school.students, school.student_limit), school.director_name && c.director(school.director_name), contact(school.phone, school.email),
      ]}
      actions={school.delete_after
        ? <Button small variant="outline" icon="check" disabled={busy} onClick={() => confirm({ title: c.undeleteTitle(school.name), text: c.undeleteText, confirmLabel: c.undeleteYes, icon: "check" }, () => run("team_cancel_deletion", { p_school_id: school.id }, c.undeleted))}>{c.undelete}</Button>
        : <Button small variant="outline" icon="calendar" disabled={busy} onClick={() => setExtending(school)}>{c.extend}</Button>} />;
  };

  const cards = { orders: orders.map(orderCard), packs: packs.map(packCard), requests: requests.map(requestCard), schools: schools.map(schoolCard) }[tab];
  const more = useShowMore(cards);

  return <div className="app-shell team-shell" {...page}>
    <header className="topbar team-bar">
      <div className="brand"><BrandMark /><div><strong className="wm" dir="ltr">Classtra</strong><small>{c.space}</small></div></div>
      <div className="topbar-right"><LangPicker label={c.language} /><Button small variant="outline" icon="logout" onClick={() => { void signOut(); }}>{c.signOut}</Button></div>
    </header>
    <main className="content-wrap">
      <PageHeader eyebrow={c.eyebrow} title={c.title} description={`${c.description} ${email}`} />
      <div className="metrics-grid metrics-grid-4">
        <MetricCard label={c.mOrders} value={String(waiting.orders.length)} note={c.mOrdersNote(waiting.orders.filter((order) => order.status === "nouveau").length)} icon="wallet" highlight={waiting.orders.length > 0} />
        <MetricCard label={c.mPacks} value={String(waiting.packs.length)} note={c.mPacksNote} icon="users" />
        <MetricCard label={c.mRequests} value={String(waiting.requests.length)} note={c.mRequestsNote} icon="tray" />
        <MetricCard label={c.mSchools} value={String(waiting.schools.length)} note={c.mSchoolsNote} icon="clock" />
      </div>
      <Panel className="table-panel">
        <div className="filter-bar">
          <div className="tabs choice-row" role="group" aria-label={c.title}>{TABS.map((item) =>
            <button type="button" key={item} className={tab === item ? "active" : ""} aria-pressed={tab === item} onClick={() => setTab(item)}>{c.tabs[item]}{waiting[item].length > 0 ? ` (${waiting[item].length})` : ""}</button>)}</div>
        </div>
        <div className="filter-bar">
          <div className="search-box"><Icon name="search" size={16} /><input aria-label={c.search} placeholder={c.search} value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          <div className="tabs choice-row" role="group" aria-label={c.todo}>
            <button type="button" className={all ? "" : "active"} aria-pressed={!all} onClick={() => setAll(false)}>{c.todo}</button>
            <button type="button" className={all ? "active" : ""} aria-pressed={all} onClick={() => setAll(true)}>{c.all}</button>
          </div>
          <button type="button" className="text-button" disabled={busy} onClick={() => { void act(reload); }}>{c.refresh}</button>
        </div>
        {cards.length ? <><RecordList label={c.tabs[tab]}>{more.visible}</RecordList>{more.button}</>
          : <EmptyState title={query ? c.noMatch : c.empty} text={query ? c.noMatchText : c.emptyText} />}
      </Panel>
    </main>
    {noteFor && <FormModal title={c.noteTitle} subtitle={noteFor.school_name} submitLabel={c.note} onClose={() => setNoteFor(null)} initial={{ notes: noteFor.notes ?? "" }}
      fields={[{ key: "notes", label: c.note, type: "textarea", full: true }]}
      onSubmit={(values) => run("team_set_order_notes", { p_order_id: noteFor.id, p_notes: values.notes.trim() || null }, c.noteSaved)} />}
    {quoteFor && <FormModal title={c.packTitle(nameOf(quoteFor.school_id))} subtitle={c.packQuote} submitLabel={c.packPaid} onClose={() => setQuoteFor(null)} initial={{ students: "" }}
      fields={[{ key: "students", label: c.packStudents, type: "number", required: true, min: 1, max: 100000, full: true, hint: c.packStudentsHint }]}
      onSubmit={(values) => run("team_set_pack_status", { p_pack_id: quoteFor.id, p_status: "payé", p_students: Number(values.students) }, c.saved)} />}
    {extending && <FormModal title={c.extendTitle(extending.name)} subtitle={extending.paid_until ? c.until(formatDate(extending.paid_until, "long")) : c.state.none} submitLabel={c.extend} onClose={() => setExtending(null)} initial={{ billing: "monthly" }}
      fields={[{ key: "billing", label: c.extendFor, type: "select", required: true, full: true, hint: c.extendHint, options: PLANS.map((plan) => ({ value: plan.id, label: c.billing[plan.id] })) }]}
      onSubmit={(values) => run("team_extend_school", { p_school_id: extending.id, p_billing: values.billing }, (until) => c.extended(formatDate(String(until), "long")))} />}
    {question && <ConfirmDialog question={question.ask} onAnswer={(yes) => { const next = question.yes; setQuestion(null); if (yes) void act(next); }} />}
    {notice && <div key={notice.text} className="toast" role={notice.warning ? "alert" : "status"}><span className={notice.warning ? "toast-check toast-warning" : "toast-check"}><Icon name={notice.warning ? "warning" : "check"} size={14} /></span><span>{notice.text}</span><button onClick={clearNotice} aria-label={close}><Icon name="close" size={14} /></button></div>}
  </div>;
}
