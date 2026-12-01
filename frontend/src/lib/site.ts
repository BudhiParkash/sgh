import { INDEPENDENCE_DISCLAIMER, SITE_NAME } from "@sgh/shared";

export const siteConfig = {
  name: SITE_NAME,
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://shivanshigaming.com",
  owner: "Shivanshi Tripathi",
  description:
    "Your ultimate destination for BGMI tournaments, sensitivity setups and mobile gaming intelligence.",
  disclaimer: INDEPENDENCE_DISCLAIMER,
  /** Public contact — provided by the owner on 2026-11-23. */
  contact: {
    name: "Budhi Parkash",
    email: "budhiparkash00@gmail.com",
  },
  /**
   * Grievance Officer (IT Rules 2021). Name/email provided; postal address still required
   * before the Grievance Redressal page can be published (placeholder guard, M8).
   */
  grievanceOfficer: {
    name: "Budhi Parkash",
    email: "budhiparkash00@gmail.com",
    address: "",
  },
  /**
   * Official social profiles. Empty entries are not rendered anywhere (no placeholder links).
   * Order here = display order in the footer.
   */
  socials: {
    youtube: "https://www.youtube.com/@ShivanshiGamings",
    instagram: "https://www.instagram.com/shivanshigaming/",
    instagramChannel: "https://www.instagram.com/channel/7zFYFMVALxg8FyMh/",
    facebook: "https://www.facebook.com/profile.php?id=61583809210977",
    discord: "",
    telegram: "",
    x: "",
  },
} as const;

export const socialLabels: Record<keyof typeof siteConfig.socials, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  instagramChannel: "Instagram Channel",
  facebook: "Facebook",
  discord: "Discord",
  telegram: "Telegram",
  x: "X (Twitter)",
};

export interface NavItem {
  label: string;
  href: string;
  /** false = only in the mobile menu (the logo already links home). */
  desktop?: boolean;
  /** Desktop: shown under the "More" dropdown instead of the top bar. */
  more?: boolean;
}

/** Top bar = the main features; everything else sits under "More" (desktop) or in the menu (mobile). */
export const mainNav: NavItem[] = [
  { label: "Home", href: "/", desktop: false },
  { label: "Tournaments", href: "/tournaments" },
  { label: "Custom Rooms", href: "/custom-rooms" },
  { label: "Find Squad", href: "/squad-finder" },
  { label: "Rewards", href: "/rewards" },
  { label: "Sensitivity", href: "/sensitivity" },
  { label: "Gaming Guides", href: "/guides", more: true },
  { label: "News", href: "/news", more: true },
  { label: "Resources", href: "/resources", more: true },
  { label: "About", href: "/about", more: true },
  { label: "Contact Us", href: "/contact", more: true },
];

/** Homepage shortcut tiles: every feature one tap away, with a plain one-line explanation. */
export const featureTiles = [
  { key: "tournaments", label: "Tournaments", href: "/tournaments", text: "Upcoming and live BGMI tournaments, dates and results." },
  { key: "rooms", label: "Custom Rooms", href: "/custom-rooms", text: "Free rooms you can join with your squad. Win SGC coins." },
  { key: "squad", label: "Find Squad", href: "/squad-finder", text: "No team? Find teammates or use Quick Match." },
  { key: "rewards", label: "Rewards & Daily Spin", href: "/rewards", text: "Spin daily, earn SGC coins, redeem vouchers." },
  { key: "sensitivity", label: "Sensitivity", href: "/sensitivity", text: "Best sensitivity settings for your phone." },
  { key: "guides", label: "Guides & News", href: "/guides", text: "Tips, gun guides and the latest BGMI news." },
] as const;

export const footerNav: { title: string; items: NavItem[] }[] = [
  {
    title: "Explore",
    items: [
      { label: "My saved", href: "/saved" },
      { label: "Tournaments", href: "/tournaments" },
      { label: "Custom Rooms", href: "/custom-rooms" },
      { label: "Squad Finder", href: "/squad-finder" },
      { label: "Rewards", href: "/rewards" },
      { label: "Sensitivity Finder", href: "/sensitivity" },
      { label: "Gaming Guides", href: "/guides" },
      { label: "News", href: "/news" },
      { label: "Resources", href: "/resources" },
    ],
  },
  {
    title: "Legal",
    items: [
      { label: "Privacy Policy", href: "/legal/privacy-policy" },
      { label: "Terms and Conditions", href: "/legal/terms" },
      { label: "Disclaimer", href: "/legal/disclaimer" },
      { label: "Cookie Policy", href: "/legal/cookie-policy" },
      { label: "Copyright Policy", href: "/legal/copyright" },
      { label: "Advertising Disclosure", href: "/legal/advertising-disclosure" },
      { label: "Affiliate Disclosure", href: "/legal/affiliate-disclosure" },
      { label: "Community Guidelines", href: "/legal/community-guidelines" },
    ],
  },
  {
    title: "Support",
    items: [
      { label: "About Shivanshi Gaming Hub", href: "/about" },
      { label: "Contact Us", href: "/contact" },
      { label: "Grievance Redressal", href: "/legal/grievance" },
      { label: "Report Content", href: "/report" },
    ],
  },
];
