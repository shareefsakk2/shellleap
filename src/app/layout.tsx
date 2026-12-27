import type { Metadata } from "next";
import "./fonts.css";
import "./globals.css";
import React from "react";
import dynamic from "next/dynamic";

// Asked for at once, so that the first screen doesn't change its font
const FIRST_FONTS = ["ibm-plex-sans-latin", "ibm-plex-mono-400-latin", "ibm-plex-mono-500-latin"];

export const metadata: Metadata = {
  title: "ShellLeap",
  description: "Advanced SSH & SFTP Client",
};

const ShellLayout = dynamic(() => import("@/components/ShellLayout").then(mod => mod.ShellLayout), {
  ssr: false,
});

const THEME_BOOT = `try{var t=(JSON.parse(localStorage.getItem('shellleap-settings')||'{}').state||{}).settings;t=t&&t.appearance&&t.appearance.theme||'system';if(t==='system')t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.dataset.theme=t==='light'?'light':'dark'}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        {FIRST_FONTS.map((f) => <link key={f} rel="preload" href={`/fonts/${f}.woff2`} as="font" type="font/woff2" crossOrigin="" />)}
        {/* Apply the saved theme (or the OS one) before first paint, so light mode doesn't flash dark */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="antialiased flex flex-col h-screen bg-canvas text-fg overflow-hidden">
        <ShellLayout>{children}</ShellLayout>
      </body>
    </html>
  );
}
