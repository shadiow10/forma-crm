import { useEffect, useState } from "react";
import { Complaints } from "./pages/Complaints";
import { rolePages } from "./auth";
import type { Member, GoTo, PageKey } from "./auth";
import { useAppT } from "./appCopy";
import { friendlyError, useData } from "./data";
import { usePage } from "./i18n";
import { matches } from "./lib/search";
import { supabase } from "./lib/supabase";
import { Certificates, Settings } from "./pages/Admin";
import type { SettingsTab } from "./pages/Admin";
import { LangPicker } from "./i18n";
import { Attendance } from "./pages/Attendance";
import { Courses, Teachers } from "./pages/Catalog";
import { Dashboard } from "./pages/Dashboard";
import { GroupDrawer, Groups, Planning } from "./pages/Groups";
import { Analytics } from "./pages/Analytics";
import { Payments } from "./pages/Payments";
import { Rooms } from "./pages/Rooms";
import { StudentDrawer } from "./pages/StudentDrawer";
import { Enrollments, Students } from "./pages/Students";
import { BrandMark, Icon, formatDate, initials } from "./ui";
import type { IconName } from "./ui";

// Each page has its own address so refresh, back/forward and shared links work.
// Grouped by use (redesign): what is done every day first, then organising, then follow-up;
// Settings stands alone at the bottom of the menu.
type Section = "daily" | "organisation" | "followUp" | "settings";
const PAGES: { key: PageKey; path: string; icon: IconName; section: Section }[] = [
  { key: "dashboard", path: "/", icon: "grid", section: "daily" },
  { key: "students", path: "/etudiants", icon: "graduation", section: "daily" },
  { key: "attendance", path: "/presences", icon: "roll", section: "daily" },
  { key: "payments", path: "/paiements", icon: "wallet", section: "daily" },
  { key: "enrollments", path: "/inscriptions", icon: "enrol", section: "organisation" },
  { key: "formations", path: "/formations", icon: "book", section: "organisation" },
  { key: "teachers", path: "/formateurs", icon: "teacher", section: "organisation" },
  { key: "groups", path: "/groupes", icon: "users", section: "organisation" },
  { key: "planning", path: "/planning", icon: "calendar", section: "organisation" },
  { key: "rooms", path: "/salles", icon: "door", section: "organisation" },
  { key: "analytics", path: "/statistiques", icon: "chart", section: "followUp" },
  { key: "certificates", path: "/certificats", icon: "award", section: "followUp" },
  { key: "complaints", path: "/reclamations", icon: "warning", section: "followUp" },
  { key: "settings", path: "/parametres", icon: "settings", section: "settings" },
];
const SECTIONS: Section[] = ["daily", "organisation", "followUp", "settings"];
const pathOf = (key: PageKey) => PAGES.find((page) => page.key === key)!.path;
const pageAt = (path: string) => PAGES.find((page) => page.path === (path.replace(/\/+$/, "") || "/"))?.key;

// A free trial shows its days left all along; a paid plan nothing before its last week, then a
// warning, then the read-only notice. The director gets a button to choose a plan (Settings, 0033);
// a secretaire or a teacher only sees why saving stopped.
function SubscriptionBanner({ onChoose }: { onChoose: () => void }) {
  const { subscription, isDirector, school, reload, notify } = useData();
  const copy = useAppT();
  const t = copy.banner;
  // A scheduled deletion (0034) comes first. Only the Classtra team can cancel it (0040).
  if (school.delete_after) {
    return <div className="demo-banner" role="alert"><Icon name="trash" size={15} /><span><strong>{t.deletingTitle}</strong> {t.deletingText(formatDate(school.delete_after, "long"))}</span></div>;
  }
  const renew = isDirector ? "" : t.renewTeam;
  // Choosing a plan only once one is needed: a free trial, or a subscription that has ended.
  const choose = isDirector && subscription.state !== "active" && <button className="text-button" onClick={onChoose}>{t.choosePlan}</button>;
  const left = (days: number, zero: string) => (days === 0 ? zero : t.days(days));
  if (subscription.state === "trial")
    return <div className="demo-banner trial-banner" role="note"><Icon name="spark" size={15} /><span><strong>{t.trialTitle}</strong> {t.trialText(subscription.daysLeft)}{renew}</span>{choose}</div>;
  if (subscription.state === "active" && subscription.daysLeft <= 7)
    return <div className="demo-banner" role="note"><Icon name="calendar" size={15} /><span><strong>{t.dueTitle}</strong> {t.dueText(left(subscription.daysLeft, t.lessThanDay))}{renew}</span>{choose}</div>;
  if (subscription.state === "grace")
    return <div className="demo-banner" role="alert"><Icon name="warning" size={15} /><span><strong>{t.graceTitle}</strong> {t.graceText(left(subscription.daysLeft, t.today))}{renew}</span>{choose}</div>;
  if (subscription.state === "frozen")
    return <div className="demo-banner" role="alert"><Icon name="lock" size={15} /><span><strong>{t.frozenTitle}</strong> {t.frozenText}{renew}</span>{choose}</div>;
  return null;
}

// Top right: who is signed in, and signing out (asked first: on a shared computer it is costly).
function AccountMenu({ name, onSignOut }: { name: string; onSignOut: () => void }) {
  const t = useAppT();
  const { ask } = useData();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!(event.target as Element).closest(".account-menu")) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape); };
  }, [open]);
  const signOut = async () => {
    setOpen(false);
    if (await ask({ title: t.settings.signOutTitle, text: t.settings.signOutText, confirmLabel: t.common.signOut, icon: "logout", danger: true })) onSignOut();
  };
  return <div className="account-menu">
    <button type="button" className="account-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title={t.settings.signedInAs(name)}>
      <span className="account-avatar">{initials(name)}</span><span className="account-name">{name}</span><Icon name="chevronDown" size={14} />
    </button>
    {open && <div className="account-popover" role="menu">
      <span className="account-who">{t.settings.signedInAs(name)}</span>
      <button type="button" role="menuitem" className="settings-logout" onClick={signOut}><Icon name="logout" size={16} />{t.common.signOut}</button>
    </div>}
  </div>;
}

export default function App({ member, email, userId, onSignOut }: { member: Member; email: string; userId: string; onSignOut: () => void }) {
  const { school, students, groups, canEdit, readOnly, notice, noticeWarning, noticeRetry, clearNotice, isSoutien, syncing } = useData();
  const t = useAppT();
  const page_ = usePage();
  // An école de soutien hands out no certificates.
  const allowed = rolePages[member.role].filter((key) => !(isSoutien && key === "certificates"));
  const resolve = (key: PageKey | undefined) => (key && allowed.includes(key) ? key : allowed[0]);
  const [page, setPage] = useState<PageKey>(() => resolve(pageAt(window.location.pathname)));
  const [attendance, setAttendance] = useState<{ group?: number; at?: { date: string; slot: number } }>({});
  // A student card's QR code opens /etudiants?eleve=<id>: straight to that student's profile.
  const [studentId, setStudentId] = useState<number | null>(() => Number(new URLSearchParams(window.location.search).get("eleve")) || null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("school");
  const [search, setSearch] = useState("");
  const displayName = member.full_name || email;

  // Fix the address when it pointed to a page this role cannot open, and follow back/forward.
  useEffect(() => {
    if (window.location.pathname !== pathOf(page) || window.location.search) window.history.replaceState(null, "", pathOf(page));
    const onPop = () => setPage(resolve(pageAt(window.location.pathname)));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { document.title = `${t.nav[page]} · ${school.name}`; }, [page, school.name, t]);

  const goTo: GoTo = (key, forGroup, at) => {
    if (!allowed.includes(key)) return;
    if (key === "attendance") setAttendance({ group: forGroup, at });
    if (key !== page) window.history.pushState(null, "", pathOf(key));
    setPage(key);
    setSidebarOpen(false);
    window.scrollTo({ top: 0 });
  };

  const query = search.trim();
  const results = query.length < 2 ? [] : [
    ...students.filter((student) => matches(query, student.full_name, student.phone, student.email)).slice(0, 6)
      .map((student) => ({ key: `s${student.id}`, label: student.full_name, hint: student.phone, open: () => setStudentId(student.id) })),
    ...groups.filter((group) => matches(query, group.name)).slice(0, 4)
      .map((group) => ({ key: `g${group.id}`, label: group.name, hint: t.common.group, open: () => setGroupId(group.id) })),
  ];

  const renderPage = () => {
    switch (page) {
      case "dashboard": return <Dashboard goTo={goTo} openStudent={setStudentId} />;
      case "students": return <Students openStudent={setStudentId} />;
      case "enrollments": return <Enrollments openStudent={setStudentId} />;
      case "formations": return <Courses />;
      case "teachers": return <Teachers />;
      case "groups": return <Groups openGroup={setGroupId} />;
      case "planning": return <Planning openGroup={setGroupId} goTo={goTo} />;
      case "attendance": return <Attendance key={JSON.stringify(attendance)} initialGroupId={attendance.group} at={attendance.at} />;
      case "payments": return <Payments openStudent={setStudentId} />;
      case "rooms": return <Rooms openGroup={setGroupId} />;
      case "analytics": return <Analytics />;
      case "certificates": return <Certificates />;
      case "complaints": return <Complaints openStudent={setStudentId} />;
      case "settings": return <Settings userId={userId} tab={settingsTab} />;
    }
  };

  return <div className="app-shell" {...page_}>
    <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
      <div className="brand"><BrandMark /><div><strong className="wm" dir="ltr">Classtra</strong><small>{t.tagline}</small></div><button className="mobile-close" onClick={() => setSidebarOpen(false)} aria-label={t.common.closeMenu}><Icon name="close" size={18} /></button></div>
      <div className="school-switcher"><span className="school-avatar">{initials(school.name)}</span><div><strong>{school.name}</strong><span>{t.roles[member.role]}</span></div></div>
      {/* The language is chosen here, small, right under the school (user request), not in the settings. */}
      <div className="sidebar-lang"><LangPicker label={t.settings.fLanguage} /></div>
      <nav className="nav-groups" aria-label={t.navGroup}>{SECTIONS.map((section) => {
        const items = PAGES.filter((item) => item.section === section && allowed.includes(item.key));
        if (!items.length) return null;
        return <div className={`nav-group nav-group-${section}`} key={section}>
          {section !== "settings" && <span className="nav-label">{t.navSections[section]}</span>}
          {items.map((item) => <a key={item.key} href={item.path} className={`nav-item ${page === item.key ? "active" : ""}`} aria-current={page === item.key ? "page" : undefined}
            onClick={(event) => { if (event.ctrlKey || event.metaKey || event.shiftKey) return; event.preventDefault(); goTo(item.key); }}>
            <Icon name={item.icon} size={17} /><span>{t.nav[item.key]}</span>
          </a>)}
          {/* Settings' three sections, right under it (director only): school, users, activity log. */}
          {section === "settings" && member.role === "director" && <div className="nav-sub" role="group" aria-label={t.nav.settings}>
            {([["school", "building", t.settings.tabSchool], ["users", "users", t.settings.tabUsers], ["activity", "clock", t.settings.tabActivity]] as [SettingsTab, IconName, string][]).map(([key, icon, label]) =>
              <button type="button" key={key} className={`nav-sub-item ${page === "settings" && settingsTab === key ? "active" : ""}`} aria-current={page === "settings" && settingsTab === key ? "page" : undefined}
                onClick={() => { setSettingsTab(key); goTo("settings"); }}><Icon name={icon} size={15} /><span>{label}</span></button>)}
          </div>}
        </div>;
      })}</nav>
    </aside>
    {sidebarOpen && <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />}
    <main className="main-area">
      <header className="topbar">
        <div className="topbar-left"><button className="mobile-menu" onClick={() => setSidebarOpen(true)} aria-label={t.common.openMenu}><Icon name="menu" size={20} /></button><span className="breadcrumb">{school.name} <Icon name="chevron" size={13} /> {t.nav[page]}</span></div>
        <div className="topbar-right">
          {canEdit && <div className="global-search">
            <Icon name="search" size={16} />
            <input aria-label={t.common.searchLabel} placeholder={t.common.searchPlaceholder} value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setSearch(""); if (event.key === "Enter" && results[0]) { results[0].open(); setSearch(""); } }} />
            {query.length >= 2 && <div className="search-results" role="listbox">{results.length ? results.map((result) => <button key={result.key} role="option" aria-selected={false} onClick={() => { result.open(); setSearch(""); }}><strong>{result.label}</strong><span>{result.hint}</span></button>) : <span className="search-empty">{t.common.noResult}</span>}</div>}
          </div>}
          <AccountMenu name={displayName} onSignOut={onSignOut} />
        </div>
      </header>
      {school.is_demo
        ? <div className="demo-banner" role="note"><Icon name="lock" size={15} /><span><strong>{t.banner.demo}</strong> {t.banner.demoText}</span><button className="text-button" onClick={onSignOut}>{t.banner.demoLeave}</button></div>
        : <SubscriptionBanner onChoose={() => goTo("settings")} />}
      <div className="content-wrap">{renderPage()}</div>
      <footer className="app-footer"><span>Classtra · {school.name}</span><span role="status"><span className={syncing ? "status-live syncing" : "status-live"} /> {syncing ? t.common.syncing : t.common.synced}</span></footer>
    </main>
    {/* Phones: the four everyday pages always one tap away, and the full menu behind "Menu". */}
    <nav className="tabbar" aria-label={t.navSections.daily}>
      {PAGES.filter((item) => item.section === "daily" && allowed.includes(item.key)).map((item) => <a key={item.key} href={item.path} className={page === item.key ? "active" : ""} aria-current={page === item.key ? "page" : undefined}
        onClick={(event) => { if (event.ctrlKey || event.metaKey || event.shiftKey) return; event.preventDefault(); goTo(item.key); }}>
        <Icon name={item.icon} size={22} /><span>{t.nav[item.key]}</span>
      </a>)}
      <button type="button" onClick={() => setSidebarOpen(true)} aria-label={t.common.openMenu}><Icon name="menu" size={22} /><span>{t.simple.menu}</span></button>
    </nav>
    {studentId !== null && <StudentDrawer key={studentId} studentId={studentId} onClose={() => setStudentId(null)} />}
    {groupId !== null && <GroupDrawer key={groupId} groupId={groupId} onClose={() => setGroupId(null)} goTo={goTo} />}
    {notice && <div key={notice} className={noticeWarning ? "toast toast-error" : "toast"} role={noticeWarning ? "alert" : "status"}><span className={noticeWarning ? "toast-check toast-warning" : "toast-check"}><Icon name={noticeWarning ? "warning" : "check"} size={14} /></span><span>{notice}</span>{noticeRetry && <button className="toast-retry" onClick={noticeRetry}>{t.errors.retry}</button>}<button onClick={clearNotice} aria-label={t.common.close}><Icon name="close" size={14} /></button></div>}
  </div>;
}
