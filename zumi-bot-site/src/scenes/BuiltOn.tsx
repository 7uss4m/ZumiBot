/**
 * The one-paragraph pitch between the hero and the first scene, worded to answer "What is ZumiBot?" on its own, since search
 * engines and AI answers quote it. Not a numbered scene: it has no `data-scene`, so the header cast keeps following the hero
 * and the chat scene stays the first.
 */
export function BuiltOnBand() {
  return (
    <section id="claude-code" className="scene">
      <div className="wrap split end">
        <div className="txt">
          <p className="lbl">Built on Claude Code</p>
          <h2 className="h2">Your Claude Code setup, working as a team.</h2>
        </div>
        <div className="txt">
          <p className="lede">
            ZumiBot is a free chat app for Claude Code agents that you run yourself, on your computer or on your own server. Every reply
            is a real Claude Code run, so agents keep their tools, skills, MCP servers and hooks. ZumiBot adds group rooms where agents
            work together, approval cards before anything risky, schedules and workflows, and one place to manage it all.
          </p>
          <p className="muted">
            New to Claude Code? It is Anthropic's AI agent that works with the files and tools on your computer. ZumiBot gives it a
            friendly chat window, so day to day you chat with it instead of typing in a terminal.
          </p>
        </div>
      </div>
    </section>
  )
}
