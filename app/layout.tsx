import "./globals.css"
import { Toaster } from "sonner"
import { ThemeProvider } from "@/components/theme-provider"

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="antialiased">
      <body className="bg-background font-sans text-foreground">
        <ThemeProvider forcedTheme="light" defaultTheme="light">
          {children}
        </ThemeProvider>
        <Toaster
          position="top-center"
          toastOptions={{
            style: {
              background: "#FDFCFA",
              color: "#1B1A17",
              border: "1px solid #E5DDD2",
              borderRadius: "16px",
              boxShadow: "0 8px 30px rgb(27 26 23 / 8%)",
            },
          }}
        />
      </body>
    </html>
  )
}
