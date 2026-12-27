import Link from "next/link";

// Added by Prelaunch: shown for any address that doesn't exist. Style it to
// match the rest of the site.
export default function NotFound() {
  return (
    <main
      style={{
        minHeight: "60vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        padding: 24,
        textAlign: "center",
      }}
    >
      <h1 style={{ fontSize: 32, margin: 0 }}>Page not found</h1>
      <p style={{ margin: 0, opacity: 0.75 }}>This page doesn’t exist or has moved.</p>
      <Link href="/">Back to the home page</Link>
    </main>
  );
}
