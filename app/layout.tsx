import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Modoboa & AWS SES Control Plane",
  description:
    "Unified Mail Dashboard, Domain DNS Provisioning, Mailbox Management, and Webmail Client for Modoboa and AWS SES.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-slate-50 text-slate-900">
        {children}
      </body>
    </html>
  );
}
