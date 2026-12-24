// Source strings. Every other locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "Lecturn",
    defaultDescription: "Lecturn. The open-source control plane for coding agents.",
    socialImageAlt: "The Lecturn desktop app with a thread open.",
    homeLabel: "Lecturn home",
    download: "Download",
    sourceLabel: "Lecturn on GitHub",
    viewSource: "View source",
    language: "Language",
    mitLicensed: "MIT licensed",
    credit: "Based on T3 Code, MIT licensed",
    iosApp: "iOS · TestFlight",
    androidApp: "Android · coming soon",
    terms: "Terms",
    privacy: "Privacy",
    security: "Security",
  },
  home: {
    title: "Lecturn | The open-source control plane for coding agents",
    description: "Lecturn. The open-source control plane for coding agents.",
    heroTitle: ["A quiet study.", "A powerful guild.", "Your coding agents."],
    heroSub:
      "Orchestrate Claude Code, Codex, Antigravity, OpenCode, Cursor, and Grok from one surface. Bring your own subscription. Keep your work close, wherever you connect.",
    downloadForMac: "Download for macOS",
    downloadForWindows: "Download for Windows",
    downloadForLinux: "Download for Linux",
    sourceLink: "Steal our code (legally)",
    alsoOnPhone: "Also on your phone:",
    iosSoon: "iOS · TestFlight coming soon",
    androidSoon: "Android · coming soon",
    harnessTitle: "Bring your own sub",
    harnessBody:
      "Lecturn doesn't resell tokens. Plug in Claude Code, Codex, Antigravity, OpenCode, Cursor, or Grok with the credentials you already have. We orchestrate them, you keep your plan.",
    googleSignIn: "Google sign-in",
    harnessPoints: [
      "No keys resold. No quota caps.",
      "Switch models mid-thread.",
      "More harnesses shipping weekly.",
    ],
    gitVisualLabel:
      "Illustration of the Lecturn Git workflow: review a diff, commit and push changes, and open a pull request.",
    prReady: "Ready",
    prCommits: "3 commits",
    viewDiff: "View diff",
    openPullRequest: "Open pull request",
    commitPush: "Commit & push",
    gitTitle: "One button to commit, push, and make a PR.",
    gitBody:
      "Every agent thread writes to its own branch. When it's good, one button opens the PR on GitHub with a generated title, body and changelog. No terminal dance required.",
    gitPoints: [
      "Auto-generated PR titles & bodies",
      "Inline diff review before you push",
      "Draft PRs, stack PRs, amend PRs",
      "Works with your existing GitHub auth",
    ],
    openEyebrow: "Open source",
    openTitle: "If you don't like something, fork it.",
    openPoints: [
      { lead: "Change the UI.", rest: "Restyle every surface to match your taste." },
      { lead: "Add an agent.", rest: "Wire in your own tools, models, and flows." },
      { lead: "Ship your own build.", rest: "Self-host it or distribute it as your own." },
    ],
    forkOnGithub: "Fork on GitHub",
    browseSource: "Browse source",
    ctaTitle: "Your agents deserve better than a terminal.",
    ctaSub:
      "Lecturn is free, open source and fast. Install it, plug in the harness you already pay for, and let your agents get to work.",
    otherPlatforms: "Windows · Linux · other",
  },
  download: {
    title: "Download Lecturn for macOS, Windows, and Linux | Lecturn",
    description: "Download the Lecturn desktop app for macOS, Windows, or Linux.",
    breadcrumb: "Download",
    heading: "Download Lecturn",
    channelLabel: "Release channel",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "On an Intel Mac? {link}.",
    intelLink: "Download the x64 build",
    mobile: "Mobile",
    iphoneIpad: "iPhone & iPad",
    iosGuide: "TestFlight installation guide",
    comingSoon: "Coming soon",
    terminal: "Terminal",
    cliNote: "Requires Node.js. See the {guide} for other options.",
    installationGuide: "installation guide",
    channelHelp:
      "Choose Nightly for the newest desktop builds, which may be less reliable than Stable. You can open {nightly} directly. For setup and running builds together, see the {guide}.",
    nightlyPage: "the nightly download page",
    allBuilds: "All builds are on the {link}",
    releasesPage: "GitHub releases page",
    builtAgo: "Built {age}",
    loadingLatest: "Loading latest release…",
    loadingChannel: "Loading {channel} release…",
    loadFailed: "Could not load {channel} release. Browse releases",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
