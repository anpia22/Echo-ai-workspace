import { headers } from "next/headers";

export const SITE_NAME = "Echo";

export const SITE_DESCRIPTION =
  "Echo is an AI workspace that helps you think, organize ideas, analyze information, and turn conversations into a visual workspace.";

/** Paths crawlers may index. */
export const PUBLIC_PAGES = [
  {
    path: "/",
    title: "Home",
    description:
      "Open Echo, the AI workspace that thinks with you and turns conversation into a visual canvas.",
    changeFrequency: "weekly" as const,
    priority: 1,
  },
  {
    path: "/about",
    title: "About",
    description:
      "Why Echo was built: one workspace for conversational AI and visual thinking.",
    changeFrequency: "monthly" as const,
    priority: 0.8,
  },
  {
    path: "/how-it-works",
    title: "How it works",
    description:
      "How Echo turns conversation into structured visual thinking on a spatial canvas.",
    changeFrequency: "monthly" as const,
    priority: 0.8,
  },
  {
    path: "/use-cases",
    title: "Use cases",
    description:
      "Explore problems, plan projects, evaluate decisions, and create ideas with Echo.",
    changeFrequency: "monthly" as const,
    priority: 0.8,
  },
  {
    path: "/demo",
    title: "Demo",
    description:
      "Walkthrough of Echo's AI dialogue, infinite canvas, live collaboration, and meetings.",
    changeFrequency: "monthly" as const,
    priority: 0.7,
  },
  {
    path: "/blog",
    title: "Blog",
    description:
      "Notes on AI workspaces, live meetings, screen presence, and collaborative visual thinking.",
    changeFrequency: "weekly" as const,
    priority: 0.7,
  },
  {
    path: "/blog/shard-or-add-read-replicas",
    title: "Shard or Add Read Replicas? Walking Through a Real Architecture Decision",
    description:
      "A practical walkthrough of sharding vs read replicas for an API choking at 15k QPS. See the full decision map: options, trade-offs, chosen path, and follow-up tasks.",
    changeFrequency: "monthly" as const,
    priority: 0.8,
  },
  {
    path: "/blog/how-to-turn-messy-problem-into-visual-map-ai-step-by-step",
    title: "How to Turn a Messy Problem into a Visual Map with AI (Step by Step)",
    description:
      "A practical step-by-step tutorial on taking raw, unorganized notes and turning them into an actionable visual node graph using Echo's AI workspace.",
    changeFrequency: "monthly" as const,
    priority: 0.8,
  },
  {
    path: "/blog/real-time-collaboration-offline-undo-ai-workspace",
    title: "Real-Time Collaboration That Survives Bad Wi-Fi",
    description:
      "How a collaborative AI workspace handles dropped connections, slow AI responses, and mistakes with offline sync and multiplayer undo.",
    changeFrequency: "monthly" as const,
    priority: 0.7,
  },
  {
    path: "/blog/agentic-ai-multi-agent-orchestration-workspaces",
    title: "The Rise of Agentic AI and Test-Time Reasoning",
    description:
      "How autonomous multi-agent orchestration, test-time compute, and Model Context Protocol (MCP) require a shared spatial canvas for human-in-the-loop control.",
    changeFrequency: "monthly" as const,
    priority: 0.7,
  },
  {
    path: "/blog/what-problem-does-ai-solve-context-fragmentation",
    title: "What Problem Does AI Actually Solve? Context Fragmentation in Modern Work",
    description:
      "How context-aware AI workspaces eliminate meeting amnesia and solve the multi-billion dollar context fragmentation crisis.",
    changeFrequency: "monthly" as const,
    priority: 0.7,
  },
  {
    path: "/blog/ai-workspace-for-live-meetings",
    title: "AI workspace for live meetings",
    description:
      "Why an AI workspace belongs inside the meeting so conversation and the canvas stay in one room.",
    changeFrequency: "monthly" as const,
    priority: 0.6,
  },
  {
    path: "/blog/screen-presence-collaborative-meetings",
    title: "Screen presence in collaborative meetings",
    description:
      "How screen presence, screen sharing, and a single presenter keep a collaborative meeting on one workspace.",
    changeFrequency: "monthly" as const,
    priority: 0.6,
  },
  {
    path: "/blog/visual-ai-workspace-from-conversation",
    title: "Visual AI workspace",
    description:
      "How a visual AI workspace turns meeting conversation into a canvas the team can keep editing.",
    changeFrequency: "monthly" as const,
    priority: 0.6,
  },
  {
    path: "/blog/future-of-remote-meetings-ai-workspace-screen-sharing",
    title: "The Future of Remote Meetings: AI Workspaces & Screen Sharing",
    description:
      "How next-generation AI workspaces, integrated screen sharing, and real-time collaboration eliminate meeting fatigue for remote teams.",
    changeFrequency: "monthly" as const,
    priority: 0.6,
  },
  {
    path: "/blog/spatial-ai-canvas-screen-meetings-collaboration",
    title: "Beyond Static Slides: Real-Time AI Canvas & Live Screen Meetings",
    description:
      "How spatial AI canvas technology, real-time screen sharing, and interactive meetings transform brainstorming and team collaboration.",
    changeFrequency: "monthly" as const,
    priority: 0.6,
  },
  {
    path: "/privacy",
    title: "Privacy policy",
    description:
      "How Echo handles workspace content, meetings, transcripts, and information sent to the AI provider.",
    changeFrequency: "yearly" as const,
    priority: 0.3,
  },
  {
    path: "/terms",
    title: "Terms and conditions",
    description:
      "Rules for using Echo, including shared rooms, meetings, screen sharing, and AI output.",
    changeFrequency: "yearly" as const,
    priority: 0.3,
  },
];

/** Paths that must not be crawled or used as AI training material. */
// Shared conversations (/share/), invite links and the admin page are private even though the first two work without signing in.
export const PRIVATE_PATHS = ["/api/", "/meeting-test", "/app", "/share/", "/invite/", "/admin"];

export async function getSiteUrl(): Promise<string> {
  const fromEnv = process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, "");

  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto =
    h.get("x-forwarded-proto") ??
    (host?.startsWith("localhost") || host?.startsWith("127.0.0.1") ? "http" : "https");

  if (host) return `${proto}://${host}`;
  return "http://localhost:3003";
}
