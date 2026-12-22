import './globals.css';
import type { Metadata } from 'next';
import { InstrumentStrip } from '@/components/InstrumentStrip';

export const metadata: Metadata = {
  title: 'Fingerprint — Error Tracking Platform',
  description: 'Catch every crash, group duplicates, send one alert.',
  icons: {
    icon: '/favicon.ico',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body>
        <InstrumentStrip />
        <main>{children}</main>
      </body>
    </html>
  );
}
