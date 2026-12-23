function Glyph({
  name,
  size = 18,
}: {
  name: string;
  size?: number;
}): React.ReactElement {
  const paths: Record<string, React.ReactNode> = {
    graph: (
      <>
        <rect x="3" y="3" width="6" height="6" rx="1.5" />
        <rect x="15" y="15" width="6" height="6" rx="1.5" />
        <path d="M9 6h5a4 4 0 0 1 4 4v5M6 9v5a4 4 0 0 0 4 4h5" />
      </>
    ),
    tree: (
      <>
        <path d="M6 3v12a3 3 0 0 0 3 3h8M6 7h8a3 3 0 0 1 3 3v1" />
        <circle cx="6" cy="3" r="2" />
        <circle cx="18" cy="12" r="2" />
        <circle cx="18" cy="18" r="2" />
      </>
    ),
    book: (
      <>
        <path d="M12 5c-4-3-8-2-9-1v15c2-2 6-2 9 0 3-2 7-2 9 0V4c-2-1-6-2-9 1v14" />
      </>
    ),
    source: (
      <>
        <path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h6" />
      </>
    ),
    focus: (
      <>
        <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    download: (
      <>
        <path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5" />
      </>
    ),
    upload: (
      <>
        <path d="M12 16V3m-4 4 4-4 4 4M4 15v6h16v-6" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    moon: <path d="M20.7 14.1A8.8 8.8 0 0 1 9.9 3.3 8.9 8.9 0 1 0 20.7 14.1Z" />,
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2" />
      </>
    ),
    "text-size": <path d="m3 18 5-12 5 12M5 14h6m2 4 4-9 4 9m-6.5-3h5" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    send: (
      <>
        <path d="M12 19V5m-6 6 6-6 6 6" />
      </>
    ),
    link: (
      <>
        <path
          d="m10 14 4-4M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 0 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"
          transform="translate(1 0)"
        />
      </>
    ),
    spark: (
      <>
        <path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6z" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    chevron: <path d="m8 10 4 4 4-4" />,
    reset: (
      <>
        <path d="M4 10a8 8 0 1 1 2 8M4 4v6h6" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 10 6-10 6L2 9zM3 13l9 5 9-5M3 17l9 5 9-5" />
      </>
    ),
    help: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M9 9a3 3 0 1 1 5 2c-2 1-2 2-2 3m0 3h.01" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.graph}
    </svg>
  );
}
