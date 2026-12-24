function Glyph({
  name,
  size = 18,
}: {
  name: string;
  size?: number;
}): React.ReactElement {
  const paths: Record<string, React.ReactNode> = {
    sidebar: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></>,
    menu: <path d="M4 6h16M4 12h12M4 18h16" />,
    sliders: <><path d="M3 7h4m4 0h10M3 17h10m4 0h4" /><circle cx="9" cy="7" r="2.5" /><circle cx="15" cy="17" r="2.5" /></>,
    settings: <><path d="M10 3h4l.7 2.2 1.9 1.1 2.3-.5 2 3.5-1.6 1.7v2l1.6 1.7-2 3.5-2.3-.5-1.9 1.1L14 21h-4l-.7-2.2-1.9-1.1-2.3.5-2-3.5L4.7 13v-2L3.1 9.3l2-3.5 2.3.5 1.9-1.1Z" /><circle cx="12" cy="12" r="3.4" /></>,
    folder: <path d="M3 7V6a2 2 0 0 1 2-2h5l2.5 3H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18" />,
    chat: <path d="M6 18v3l5-3h7a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3ZM8 9h8m-8 4h5" />,
    search: <><circle cx="10.5" cy="10.5" r="6.8" /><path d="m16 16 5 5" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 7 0 0 1 16 0" /></>,
    logout: <path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5m0-8h11m-4-4 4 4-4 4" />,
    edit: <path d="M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1Zm10-10 4 4" />,
    copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" /></>,
    trash: <path d="M3 6h18m-12 0V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7" />,
    right: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>,
    bottom: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 14h18" /></>,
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
    minus: <path d="M5 12h14" />,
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
