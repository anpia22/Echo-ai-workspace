import { SITE_DESCRIPTION, SITE_NAME } from "@/lib/site";

/**
 * Structured data and answer-ready copy for search engines and AI answer engines.
 * Keep the one-line definition identical everywhere so models learn one description.
 */

export const ECHO_DEFINITION =
  "Echo is an AI workspace where technical founders and engineers talk a messy problem through with AI, turn it into a visual map of options, decisions and tasks, and reshape that map so the AI works from their version.";

export const ECHO_FEATURES = [
  "Conversational AI that helps you think through problems and decisions",
  "Infinite spatial canvas that turns conversation into connected visual structure",
  "Real-time collaboration with shared cursors in the same workspace",
  "Live meetings with screen sharing and a single presenter",
  "Persistent workspace so ideas can be continued where they were left",
  "Ask a question and get an answer from your saved work, with sources",
  "Replies and new canvas items that appear while the AI is still answering",
  "A notice when the AI is working for a teammate on the same conversation",
  "Team invites with editor and viewer roles",
  "Read-only public links for sharing a single conversation",
  "Undo and redo of your own changes, without undoing teammates' work",
  "Edits that wait and save automatically after a dropped connection",
];

export const ECHO_FAQ: { question: string; answer: string }[] = [
  {
    question: "What is Echo?",
    answer: ECHO_DEFINITION,
  },
  {
    question: "What is an AI workspace?",
    answer:
      "An AI workspace is a single place where you converse with AI, organize the resulting ideas visually, and keep that context for later. Echo combines AI dialogue with an infinite canvas so conversation and visual thinking stay connected instead of being scattered across chat threads and separate whiteboards.",
  },
  {
    question: "How does Echo turn conversation into a visual canvas?",
    answer:
      "You talk an idea through with Echo. As the thinking becomes clearer, Echo helps organize it into connected concepts, options, and decisions on a spatial canvas that you and your team can keep editing.",
  },
  {
    question: "Can I ask Echo what we already decided?",
    answer:
      "Yes. Use Ask to put a question to your workspace. Echo answers from the saved canvas items and chat messages in that workspace, cites the ones it used, and says when they do not answer the question. Meeting transcripts are not searched yet. AI answers can be wrong, so open the sources for anything that matters.",
  },
  {
    question: "Can I use Echo with my team?",
    answer:
      "Yes. Start alone, then invite teammates with a link and choose whether they can edit or only view. Members see the same canvas with live cursors, and you can meet and share your screen in a live room.",
  },
  {
    question: "Can I share a conversation with someone outside my team?",
    answer:
      "Yes. Create a public read-only link to one conversation and its canvas. Anyone with the link can read it without an account, but cannot edit it. Links can expire, and you can turn them off at any time.",
  },
  {
    question: "Who can see my workspace?",
    answer:
      "Only the people you invite. Workspaces are private to their members, who can be editors or viewers. Nothing is public unless you create a public link for a specific conversation. See the privacy policy for how data is handled.",
  },
  {
    question: "How is Echo different from a chat assistant or a whiteboard?",
    answer:
      "A chat assistant keeps ideas in a linear thread and a whiteboard has no AI reasoning. Echo connects both: AI conversation produces structure on a canvas, and the canvas stays available as context for the next conversation.",
  },
  {
    question: "Does Echo connect to Linear or GitHub?",
    answer:
      "Not yet. Tasks can be copied out as Markdown today. Sync with issue trackers is on the roadmap.",
  },
  {
    question: "Where does my data go?",
    answer:
      "Workspace records are stored in Supabase. Prompts go to NVIDIA's Nemotron model. Voice transcription uses a speech-to-text provider. Details are in the privacy policy.",
  },
  {
    question: "Does Echo keep my workspace between sessions?",
    answer:
      "Yes. Echo workspaces are persistent, so you can return to your canvas and continue exactly where you left off. See the privacy policy for how workspace content is handled.",
  },
];

export function organizationJsonLd(siteUrl?: string) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": siteUrl ? `${siteUrl}/#organization` : undefined,
    name: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: siteUrl,
    logo: siteUrl ? `${siteUrl}/android-chrome-512x512.png` : undefined,
  };
}

export function websiteJsonLd(siteUrl?: string) {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: siteUrl,
    publisher: siteUrl ? { "@id": `${siteUrl}/#organization` } : undefined,
  };
}

export function softwareApplicationJsonLd(siteUrl?: string) {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    description: ECHO_DEFINITION,
    url: siteUrl,
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "AI workspace",
    operatingSystem: "Web",
    featureList: ECHO_FEATURES,
  };
}

export function faqJsonLd(items: { question: string; answer: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

export function breadcrumbJsonLd(items: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}
