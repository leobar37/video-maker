import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

export function PageShell(props: {
  stage: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          Content studio
        </Link>
        <nav aria-label="Main navigation">
          <Link
            to="/"
            activeOptions={{ exact: true }}
            activeProps={{ className: "active" }}
          >
            Projects
          </Link>
          <Link to="/publications" activeProps={{ className: "active" }}>
            Published
          </Link>
        </nav>
      </header>
      <main className={`shell${props.detail ? " with-detail" : ""}`}>
        <div className="stage">
          {props.children}
          {props.stage}
        </div>
        {props.detail && <aside className="detail">{props.detail}</aside>}
      </main>
    </>
  );
}

export function MediaCard(props: {
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string | undefined>;
  title: string;
  subtitle?: string;
  cover?: string;
  state?: string;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const body = (
    <>
      <div className="thumb">
        {props.cover ? (
          <img src={props.cover} alt="" loading="lazy" />
        ) : (
          <div className="thumb-empty">Thumbnail unavailable</div>
        )}
        {props.state && <span className="badge">{props.state}</span>}
      </div>
      <h3>{props.title}</h3>
      {props.subtitle && <p>{props.subtitle}</p>}
    </>
  );
  return props.onSelect ? (
    <button
      type="button"
      className={`card${props.selected ? " selected" : ""}`}
      onClick={props.onSelect}
    >
      {body}
    </button>
  ) : (
    <Link
      to={props.to}
      params={props.params}
      search={props.search}
      className={`card${props.selected ? " selected" : ""}`}
    >
      {body}
    </Link>
  );
}
