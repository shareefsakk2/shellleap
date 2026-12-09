import type { Metadata } from "next";
import { IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";
import React from "react";
import dynamic from "next/dynamic";

const uiFont = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-ui" });
const codeFont = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-code" });

export const metadata: Metadata = {
  title: "ShellLeap",
  description: "Advanced SSH & SFTP Client",
};

const ShellLayout = dynamic(() => import("@/components/ShellLayout").then(mod => mod.ShellLayout), {
  ssr: false,
});

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="dark" className={`${uiFont.variable} ${codeFont.variable}`}>
      <body className="antialiased flex flex-col h-screen bg-canvas text-fg overflow-hidden">
        <ShellLayout>{children}</ShellLayout>
      </body>
    </html>
  );
}
