import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Soundbirdy — Free Open-Source Music Analysis, Stems & Chords",
  description:
    "Account-free, database-free music workstation: AI/DSP 4-stem separation, real-time chord detection, key & BPM analysis, synchronized lyrics, virtual piano, and local IndexedDB workspace.",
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
