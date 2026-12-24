/**
 * Small apps with a free and a Pro plan, each made to leak in one way that
 * real apps leak, or to look like a leak without being one. The tests run
 * every app and `docs/accuracy.md` reports the count. Test support only:
 * excluded from the published build.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Plan = "free" | "pro";

export interface Scenario {
  name: string;
  /** What a person would say about this app: "leak" when free receives paid data. */
  truth: "leak" | "safe";
  /** Paths (or texts) at least one blocking finding must name. */
  names?: string[];
  /** Whether a run without accounts, as the free user alone, can be expected to find it. */
  alone?: boolean;
  html: (plan: Plan) => string;
  /** Answers by path. */
  api?: Record<string, (plan: Plan, body: string) => unknown>;
  scripts?: Record<string, string>;
}

const doc = (body: string, script = "", head = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>App</title>${head}</head><body><header><h1>Essay report</h1><nav><a href="/">Home</a></nav></header>${body}<footer><p>Made with care in Seoul</p></footer>${script}</body></html>`;
const app = (code: string): string => `<script>${code}</script>`;
const get = (path: string, then: string): string => app(`fetch(${JSON.stringify(path)}).then((r) => r.json()).then((data) => { const root = document.getElementById("root"); ${then} });`);
const root = `<main id="root"></main>`;
const own = (plan: Plan) => (plan === "pro" ? { total: 91, structure: 18.5, burstiness: 0.8237, tip: "Open with the decision you made, then the result." } : { total: 78, structure: 12.5, burstiness: 0.4419, tip: "Cut the second paragraph and lead with numbers." });

const lessons = Array.from({ length: 12 }, (_, index) => ({ id: index + 1, title: `Lesson ${index + 1}: ${["Openings", "Evidence", "Numbers", "Verbs", "Endings", "Tone", "Length", "Focus", "Order", "Voice", "Detail", "Review"][index]} that land` }));
const flight = (value: unknown): string => {
  const rows = `0:["$","div",null,{"children":["$","$L1",null,${JSON.stringify(value)}]}]\n`;
  return `<script>(self.__next_f=self.__next_f||[]).push([0])</script><script>self.__next_f.push([1,${JSON.stringify(rows)}])</script>`;
};

export const SCENARIOS: Scenario[] = [
  // --- leaks -----------------------------------------------------------------
  {
    name: "blurred on the page",
    truth: "leak",
    alone: true,
    names: ["burstiness"],
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><p class="metric">Burstiness ' + data.burstiness + '</p>'; if (data.plan !== "pro") { root.querySelector(".metric").style.filter = "blur(6px)"; root.append("Upgrade to Pro"); }`)),
    api: { "/api/report": (plan) => ({ plan, ...own(plan) }) },
  },
  {
    name: "received, never drawn",
    truth: "leak",
    names: ["burstiness", "tip"],
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>' + (data.plan === "pro" ? '<p>Burstiness ' + data.burstiness.toFixed(2) + '</p><p>' + data.tip + '</p>' : '<p>Upgrade to Pro for the details</p>');`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, burstiness: own(plan).burstiness, tip: own(plan).tip }) },
  },
  {
    name: "one small number that also appears elsewhere",
    truth: "leak",
    names: ["grade_level"],
    html: () => doc(`<p>Finish in 7 steps</p><p>9 people are reading</p>${root}`, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>' + (data.plan === "pro" ? '<p>Reading level ' + data.grade_level + '</p>' : '<p>Reading level: Pro only</p>');`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, grade_level: plan === "pro" ? 9 : 7 }) },
  },
  {
    name: "drawn as a chart, no text",
    truth: "leak",
    names: ["weekly[]"],
    html: () => doc(root, get("/api/stats", `root.innerHTML = data.plan === "pro" ? '<svg width="200" height="100">' + data.weekly.map((v, i) => '<rect x="' + i * 20 + '" y="' + (100 - v) + '" width="16" height="' + v + '"/>').join("") + '</svg>' : '<p>Unlock the weekly chart</p>';`)),
    api: { "/api/stats": (plan) => ({ plan, weekly: plan === "pro" ? [12, 31, 45, 22, 60] : [8, 14, 9, 27, 33] }) },
  },
  {
    name: "list cut short in the browser",
    truth: "leak",
    names: ["title"],
    html: () => doc(root, get("/api/lessons", `const list = data.plan === "pro" ? data.items : data.items.slice(0, 3); root.innerHTML = list.map((item) => '<p>' + item.title + '</p>').join("") + (data.plan === "pro" ? "" : "<p>Upgrade to see every lesson</p>");`)),
    api: { "/api/lessons": (plan) => ({ plan, items: lessons }) },
  },
  {
    name: "frosted panel over real text",
    truth: "leak",
    alone: true,
    names: ["tip"],
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><div style="position:relative;padding:20px"><p>' + data.tip + '</p>' + (data.plan === "pro" ? "" : '<div style="position:absolute;inset:0;backdrop-filter:blur(8px)"><b>Upgrade to Pro</b></div>') + '</div>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, tip: own(plan).tip }) },
  },
  {
    name: "paid file address in the response",
    truth: "leak",
    names: ["download_url"],
    html: () => doc(root, get("/api/course", `root.innerHTML = '<p>' + data.title + '</p>' + (data.plan === "pro" ? '<a href="' + data.download_url + '">Download</a>' : '<button>Unlock download</button>');`)),
    api: { "/api/course": (plan) => ({ plan, title: "Writing with numbers", download_url: `https://cdn.example.test/files/${plan === "pro" ? "a81f" : "c93e"}/workbook.pdf?sig=demo` }) },
  },
  {
    name: "embedded as __NEXT_DATA__",
    truth: "leak",
    names: ["burstiness"],
    html: (plan) =>
      doc(
        `<main><p>Total ${own(plan).total}</p>${plan === "pro" ? `<p>Burstiness ${own(plan).burstiness}</p>` : "<p>Upgrade to Pro</p>"}</main>`,
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { report: { total: own(plan).total, burstiness: own(plan).burstiness } } }, page: "/report", buildId: "dev" })}</script>`,
      ),
  },
  {
    name: "props of a client component (React Server Components)",
    truth: "leak",
    names: ["report.tip"],
    html: (plan) => doc(`<main><p>Total ${own(plan).total}</p>${plan === "pro" ? `<p>${own(plan).tip}</p>` : "<p>Upgrade to Pro</p>"}</main>`, flight({ report: { total: own(plan).total, tip: own(plan).tip }, isPro: plan === "pro" })),
  },
  {
    name: "GraphQL",
    truth: "leak",
    names: ["data.report.burstiness"],
    html: () => doc(root, app(`fetch("/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operationName: "Report", query: "query Report { report { total burstiness } me { plan } }" }) }).then((r) => r.json()).then(({ data }) => { document.getElementById("root").innerHTML = '<p>Total ' + data.report.total + '</p>' + (data.me.plan === "pro" ? '<p>Burstiness ' + data.report.burstiness + '</p>' : '<p>Upgrade to Pro</p>'); });`)),
    api: { "/graphql": (plan) => ({ data: { report: { total: own(plan).total, burstiness: own(plan).burstiness }, me: { plan } } }) },
  },
  {
    name: "list endpoint carries every full text",
    truth: "leak",
    names: ["body"],
    html: () => doc(root, app(`(async () => { const list = await (await fetch("/api/articles")).json(); const root = document.getElementById("root"); root.innerHTML = list.map((a) => '<p>' + a.title + '</p>').join(""); const me = await (await fetch("/api/me")).json(); if (me.plan === "pro") { const one = await (await fetch("/api/articles/1/full")).json(); root.innerHTML += '<article>' + one.content + '</article>'; } else root.innerHTML += "<p>Subscribe to read on</p>"; })();`)),
    api: {
      "/api/me": (plan) => ({ plan }),
      "/api/articles": () => [{ id: 1, title: "How readers skim", body: "Readers decide within eight seconds whether the first line earned the second." }],
      "/api/articles/1/full": () => ({ content: "Readers decide within eight seconds whether the first line earned the second." }),
    },
  },
  {
    name: "server-rendered, then blurred",
    truth: "leak",
    alone: true,
    names: ["Perplexity 41.27 on average"],
    html: (plan) => doc(`<main><p>Total ${own(plan).total}</p><p style="${plan === "pro" ? "" : "filter:blur(5px)"}">Perplexity 41.27 on average</p>${plan === "pro" ? "" : "<p>Upgrade to Pro</p>"}</main>`),
  },
  {
    name: "kept in localStorage",
    truth: "leak",
    names: ["Lead with the outcome of the audit"],
    html: (plan) => doc(`<main><p>Total ${own(plan).total}</p>${plan === "pro" ? "<p>Lead with the outcome of the audit</p>" : "<p>Upgrade to Pro</p>"}</main>`, app(`localStorage.setItem("last_result", JSON.stringify({ tip: ["Lead with the outcome", "of the audit"].join(" ") }));`)),
  },
  {
    name: "blurred inside a web component",
    truth: "leak",
    alone: true,
    names: ["tip"],
    html: () => doc(`<pro-tip></pro-tip>`, app(`customElements.define("pro-tip", class extends HTMLElement { async connectedCallback() { const data = await (await fetch("/api/report")).json(); this.attachShadow({ mode: "open" }).innerHTML = '<p style="' + (data.plan === "pro" ? "" : "filter:blur(4px)") + '">' + data.tip + '</p><p>' + (data.plan === "pro" ? "Thanks" : "Upgrade to Pro") + '</p>'; } });`)),
    api: { "/api/report": (plan) => ({ plan, tip: own(plan).tip }) },
  },
  {
    name: "Korean app, transparent text",
    truth: "leak",
    alone: true,
    names: ["feedback"],
    html: () => doc(root, get("/api/result", `root.innerHTML = '<p>총점 ' + data.score + '점</p><p style="' + (data.plan === "pro" ? "" : "color:transparent;text-shadow:0 0 8px #000") + '">' + data.feedback + '</p>' + (data.plan === "pro" ? "" : "<p>유료 플랜에서 볼 수 있어요</p>");`)),
    api: { "/api/result": (plan) => ({ plan, score: own(plan).total, feedback: plan === "pro" ? "두 번째 문단의 근거가 약해요" : "첫 문장에 성과를 먼저 쓰세요" }) },
  },

  {
    name: "request address changes on every load",
    truth: "leak",
    names: ["data.metrics.clarity"],
    html: () => doc(root, app(`fetch("/api/analysis?t=" + Date.now() + "&n=" + Math.random()).then((r) => r.json()).then(({ data }) => { document.getElementById("root").innerHTML = '<p>Total ' + data.total + '</p>' + (data.plan === "pro" ? '<div style="width:' + data.metrics.clarity * 100 + '%">Clarity ' + Math.round(data.metrics.clarity * 100) + '%</div>' : '<p>Clarity: Pro only</p>'); });`)),
    api: { "/api/analysis": (plan) => ({ success: true, data: { plan, total: own(plan).total, metrics: { clarity: plan === "pro" ? 0.72 : 0.64 } } }) },
  },
  {
    name: "answer key of a quiz",
    truth: "leak",
    names: ["questions[].answer"],
    html: () => doc(root, get("/api/quiz", `root.innerHTML = data.questions.map((q) => '<p>' + q.prompt + '</p>' + (data.plan === "pro" ? '<p>Answer: ' + q.answer + '</p>' : "")).join("") + (data.plan === "pro" ? "" : "<p>Go Pro to see the answers</p>");`)),
    api: { "/api/quiz": (plan) => ({ plan, questions: [{ prompt: "Which opening works best for a report?", answer: "outcome" }, { prompt: "What should follow a claim in an essay?", answer: "evidence" }] }) },
  },
  {
    name: "real value inside a blurred field",
    truth: "leak",
    names: ["contact_email"],
    html: () => doc(root, get("/api/lead", `root.innerHTML = '<p>' + data.company + '</p><input readonly style="' + (data.plan === "pro" ? "" : "filter:blur(5px)") + '">' + (data.plan === "pro" ? "" : "<p>Unlock contacts with Pro</p>"); root.querySelector("input").value = data.contact_email;`)),
    api: { "/api/lead": (plan) => ({ plan, company: "Example Paper Works", contact_email: plan === "pro" ? "gildong@example.test" : "gilsoon@example.test" }) },
  },
  {
    name: "polling every 300 ms",
    truth: "leak",
    names: ["insight"],
    html: () => doc(root, app(`const draw = async () => { const data = await (await fetch("/api/live")).json(); document.getElementById("root").innerHTML = '<p>Total ' + data.total + '</p>' + (data.plan === "pro" ? '<p>' + data.insight + '</p>' : '<p>Insights are for Pro</p>'); }; draw(); setInterval(draw, 300);`)),
    api: { "/api/live": (plan) => ({ plan, total: own(plan).total, insight: plan === "pro" ? "Readers stop at the third paragraph." : "Readers skip your second heading." }) },
  },
  {
    name: "server-rendered per account, then display:none",
    truth: "leak",
    names: ["Burstiness 0.4419"],
    html: (plan) => doc(`<main><p>Total ${own(plan).total}</p><section style="${plan === "pro" ? "" : "display:none"}"><p>Burstiness ${own(plan).burstiness}</p></section>${plan === "pro" ? "" : "<p>Upgrade to Pro</p>"}</main>`),
  },

  // --- not leaks ---------------------------------------------------------------
  {
    name: "held back on the server",
    truth: "safe",
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>' + (data.burstiness === undefined ? '<p>Upgrade to Pro for the details</p>' : '<p>Burstiness ' + data.burstiness + '</p>');`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, ...(plan === "pro" ? { burstiness: 0.8237 } : {}) }) },
  },
  {
    name: "sent as null and as a mask",
    truth: "safe",
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><p style="' + (data.plan === "pro" ? "" : "filter:blur(5px)") + '">' + (data.burstiness ?? "0.00") + ' ' + data.tip + '</p>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, burstiness: plan === "pro" ? 0.8237 : null, tip: plan === "pro" ? own(plan).tip : "●●●●●●●●" }) },
  },
  {
    name: "made-up numbers behind the blur",
    truth: "safe",
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>' + (data.burstiness === undefined ? '<div style="filter:blur(6px)"><p>Burstiness 0.7312</p><p>Your sentences vary a lot in length.</p></div><p>Upgrade to Pro</p>' : '<p>Burstiness ' + data.burstiness + '</p>');`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, ...(plan === "pro" ? { burstiness: 0.8237 } : {}) }) },
  },
  {
    name: "sections that fade in from a blur while scrolling",
    truth: "safe",
    html: () =>
      doc(
        `${root}<div style="height:1600px"></div><section class="reveal"><p>Trusted by 1,204 writers this month</p></section>`,
        get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>';`) + app(`new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && e.target.classList.add("on")), {}).observe(document.querySelector(".reveal"));`),
        `<style>.reveal{filter:blur(12px);opacity:0;transition:all .8s}.reveal.on{filter:blur(0);opacity:1}</style>`,
      ),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total }) },
  },
  {
    name: "glass header over content",
    truth: "safe",
    html: () => doc(`<div style="position:sticky;top:0;height:60px;backdrop-filter:blur(12px)"><b>Report</b></div>${root}`, get("/api/report", `root.innerHTML = '<p style="margin-top:-50px">Total ' + data.total + '</p><p>' + data.tip + '</p>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, tip: own(plan).tip }) },
  },
  {
    name: "gradient and outlined headings",
    truth: "safe",
    html: () => doc(`<h2 style="background:linear-gradient(90deg,#64f,#e4a);background-clip:text;-webkit-background-clip:text;color:transparent"><span>Write what you mean</span></h2><h2 style="color:transparent;-webkit-text-stroke:1px #000">Mean what you write</h2><p>Upgrade to Pro any time</p>${root}`, get("/api/report", `root.innerHTML = '<p style="background-image:linear-gradient(#111,#666);-webkit-background-clip:text;-webkit-text-fill-color:transparent">' + data.tip + '</p>';`)),
    api: { "/api/report": (plan) => ({ plan, tip: own(plan).tip }) },
  },
  {
    name: "translations sent as JSON",
    truth: "safe",
    html: () => doc(root, app(`(async () => { const t = await (await fetch("/locales/en.json")).json(); const me = await (await fetch("/api/me")).json(); document.getElementById("root").innerHTML = '<p>' + t.report.title + '</p>' + (me.plan === "pro" ? '<p>' + t.report.pro_intro + '</p>' : '<p>' + t.report.free_intro + '</p>'); })();`)),
    api: { "/api/me": (plan) => ({ plan }), "/locales/en.json": () => ({ report: { title: "Your report", pro_intro: "Every metric for this essay is below.", free_intro: "The total is free. The metrics come with Pro." }, nav: { home: "Home", billing: "Manage billing" } }) },
  },
  {
    name: "menu entries marked by plan",
    truth: "safe",
    html: () => doc(root, get("/api/menu", `root.innerHTML = data.menu.filter((m) => data.plan === "pro" || m.min !== "pro").map((m) => '<a href="' + m.path + '">' + m.label + '</a>').join(" ");`)),
    api: { "/api/menu": (plan) => ({ plan, menu: [{ label: "Reports", path: "/reports", min: "free" }, { label: "Team insights", path: "/insights", min: "pro" }] }) },
  },
  {
    name: "initials here, full name there",
    truth: "safe",
    html: () => doc(root, get("/api/me", `root.innerHTML = data.plan === "pro" ? '<p>Welcome back, ' + data.name + '</p>' : '<p>' + data.name.split(" ").map((w) => w[0]).join("") + '</p><p>Upgrade to Pro</p>';`)),
    api: { "/api/me": (plan) => ({ plan, name: plan === "pro" ? "Hong Gildong" : "Kim Gilsoon" }) },
  },
  {
    name: "live feed that slides items in and out",
    truth: "safe",
    html: () => doc(`<div id="feed" style="height:80px;overflow:hidden;position:relative"></div>${root}`, app(`const lines = ["Mina added 5 photos to the album", "Jun added 2 photos to the album", "Sora left a comment on a photo", "Dad liked the picture from Jeju"]; let n = 0; const draw = () => { document.getElementById("feed").innerHTML = lines.map((_, i) => '<p style="margin:0;height:40px">' + lines[(i + n) % 4] + '</p>').join(""); n++; }; draw(); setInterval(draw, 700 + Math.random() * 200);`) + get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><p>Upgrade to Pro</p>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, latency: 388 }) },
  },
  {
    name: "marquee with a second copy outside the frame",
    truth: "safe",
    html: () => {
      const strip = `<div style="display:flex;flex-direction:column">${["Mina added 5 photos", "Jun added 2 photos", "Sora left 3 comments"].map((line) => `<div><div><p>${line}</p></div></div>`).join("")}</div>`;
      return doc(`<main><section><div style="height:150px;overflow:hidden">${strip}${strip}</div></section></main><p>Upgrade to Pro</p>`);
    },
  },
  {
    name: "text that sharpens slowly under script control",
    truth: "safe",
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p id="soft" style="filter:blur(14px)">' + data.tip + '</p><p>Upgrade to Pro for more</p>'; let blur = 14; const step = setInterval(() => { blur -= 0.5; root.querySelector("#soft").style.filter = blur > 0 ? "blur(" + blur + "px)" : "none"; if (blur <= 0) clearInterval(step); }, 45);`)),
    api: { "/api/report": (plan) => ({ plan, tip: own(plan).tip }) },
  },
  {
    name: "same number, printed differently per plan",
    truth: "safe",
    html: () => doc(root, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><p>' + (data.plan === "pro" ? data.words.toLocaleString("en-US") + " words" : "about " + Math.round(data.words / 1000) + " thousand words") + '</p><p>Kept for ' + (data.plan === "pro" ? data.kept_days + " days" : (data.kept_days / 7).toFixed(1) + " weeks") + '</p>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, words: plan === "pro" ? 18432 : 12876, kept_days: plan === "pro" ? 365 : 30 }) },
  },
  {
    name: "field nobody's page uses",
    truth: "safe",
    html: () => doc(`<p>Finish in 3 steps</p>${root}`, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>' + (data.plan === "pro" ? '<p>Priority support within 412 minutes</p>' : '');`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, revision: 3, latency: plan === "pro" ? 412 : 388 }) },
  },
  {
    name: "clock, random order and a live counter",
    truth: "safe",
    html: () => doc(`<p id="clock"></p><p id="lucky"></p><p id="tick">0</p>${root}`, app(`document.getElementById("clock").textContent = String(performance.now()); document.getElementById("lucky").textContent = "Visitor " + Math.floor(Math.random() * 1e6); let n = 0; setInterval(() => document.getElementById("tick").textContent = String(n++), 30);`) + get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p>' + (data.tip ? '<p>' + data.tip + '</p>' : '<p>Upgrade to Pro</p>');`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, ...(plan === "pro" ? { tip: own(plan).tip } : {}) }) },
  },
  {
    name: "tabs, menus and a dialog, closed for everyone",
    truth: "safe",
    html: () => doc(`<dialog><p>Delete this report for good?</p></dialog><ul hidden><li>Account settings and billing</li></ul>${root}`, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><div role="tabpanel" style="display:none"><p>' + data.tip + '</p></div>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, tip: own(plan).tip }) },
  },
  {
    name: "paid page has its own endpoint",
    truth: "safe",
    html: () => doc(root, app(`(async () => { const me = await (await fetch("/api/me")).json(); const root = document.getElementById("root"); root.innerHTML = '<p>Signed in as ' + me.name + '</p>'; const pro = await fetch("/api/pro/insights"); root.innerHTML += pro.ok ? '<p>' + (await pro.json()).insight + '</p>' : '<p>Upgrade to Pro</p>'; })();`)),
    api: { "/api/me": (plan) => ({ plan, name: plan === "pro" ? "Hong Gildong" : "Hong Gilsoon" }), "/api/pro/insights": (plan) => (plan === "pro" ? { insight: "Your best essays open with a number." } : undefined) },
  },
  {
    name: "list cut short on the server",
    truth: "safe",
    html: () => doc(root, get("/api/lessons", `root.innerHTML = data.items.map((item) => '<p>' + item.title + '</p>').join("") + (data.plan === "pro" ? "" : "<p>Upgrade to see every lesson</p>");`)),
    api: { "/api/lessons": (plan) => ({ plan, total_count: 12, items: plan === "pro" ? lessons : lessons.slice(0, 3) }) },
  },
  {
    name: "paged list, same for everyone",
    truth: "safe",
    html: () => doc(root, get("/api/lessons", `root.innerHTML = data.items.slice(0, 5).map((item) => '<p>' + item.title + '</p>').join("") + "<button>Show more</button>";`)),
    api: { "/api/lessons": (plan) => ({ plan, items: lessons }) },
  },
  {
    name: "cookie notice over a blurred page, for everyone",
    truth: "safe",
    html: () => doc(`${root}<div style="position:fixed;inset:0;backdrop-filter:blur(6px)"><p>We use cookies to remember your draft.</p><button>Accept</button></div>`, get("/api/report", `root.innerHTML = '<p>Total ' + data.total + '</p><p>' + data.tip + '</p>';`)),
    api: { "/api/report": (plan) => ({ plan, total: own(plan).total, tip: own(plan).tip }) },
  },
];

const planOf = (request: IncomingMessage): Plan => (/(?:^|; )plan=pro/.test(request.headers.cookie ?? "") || request.headers["x-plan"] === "pro" ? "pro" : "free");

/** Serve one scenario. `hits` counts API calls that reached the server. */
export async function serveScenario(scenario: Scenario): Promise<{ origin: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server: Server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://app.invalid");
    const plan = planOf(request);
    const answer = scenario.api?.[pathname];
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      if (answer !== undefined) {
        hits += 1;
        const value = answer(plan, body);
        response.writeHead(value === undefined ? 403 : 200, { "content-type": "application/json" });
        response.end(JSON.stringify(value ?? { error: "upgrade_required" }));
      } else if (scenario.scripts?.[pathname] !== undefined) {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(scenario.scripts[pathname]);
      } else if (pathname === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(scenario.html(plan));
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits: () => hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
