import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Soundbirdy — Free Open-Source Music Analysis, Stems & Chords",
  description:
    "Account-free, database-free music workstation that runs entirely in the browser: on-device 4-stem separation, chord detection, key and BPM analysis, a sampled grand piano with practice loops, and a local IndexedDB workspace. Your audio is never uploaded.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-studio-950 text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
