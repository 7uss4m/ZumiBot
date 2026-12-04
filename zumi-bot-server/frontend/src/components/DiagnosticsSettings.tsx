import { useCallback, useEffect, useState } from 'react'
import type { DiagnosticsReport, DiagnosticsServers } from '@zumibot/shared/diagnostics'
import { api } from '../api'
import { cliLine, diskLine, formatBytes, formatUptime, recheckLine, serversSummary, sortServers } from '../state/diagnostics'
import { statusInfo } from '../state/extensionsPage'
import { useConnected } from '../useConnected'

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.')

function Fact({ label, value, hint, tone, testId }: { label: string; value: string; hint?: string; tone?: 'bad'; testId: string }) {
  return (
    <div className="set-row">
      <span className="set-text">
        <span className="set-label">{label}</span>
        {hint && <span className="set-hint">{hint}</span>}
      </span>
      <span className="set-value diag-value" data-tone={tone} data-testid={testId}>
        {value}
      </span>
    </div>
  )
}

/** Settings › Diagnostics: the CLIs, MCP health, the data folder, the disk and uptime, read fresh each time it opens. */
export function DiagnosticsSettings() {
  const connected = useConnected()
  const [report, setReport] = useState<DiagnosticsReport | null>(null)
  const [servers, setServers] = useState<DiagnosticsServers | null>(null)
  const [loading, setLoading] = useState(false)
  const [probing, setProbing] = useState(false)
  const [marking, setMarking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadReport = useCallback(() => {
    setLoading(true)
    api.diagnostics
      .report()
      .then(setReport, (e: unknown) => setError(errText(e)))
      .finally(() => setLoading(false))
  }, [])
  const loadServers = useCallback((refresh: boolean) => {
    setProbing(true)
    api.diagnostics
      .servers(refresh)
      .then(setServers, (e: unknown) => setError(errText(e)))
      .finally(() => setProbing(false))
  }, [])

  // On open and on each reconnect; the MCP list comes from the probe's cache unless Check again asks for a fresh one.
  useEffect(() => {
    if (!connected) return
    setError(null)
    loadReport()
    loadServers(false)
  }, [connected, loadReport, loadServers])

  const markChecked = () => {
    setMarking(true)
    setError(null)
    api.diagnostics
      .markChecked()
      .then(
        (v) => setReport((r) => (r ? { ...r, checkedClaude: v } : r)),
        (e: unknown) => setError(errText(e))
      )
      .finally(() => setMarking(false))
  }

  const recheck = report ? recheckLine(report) : null
  const disk = report ? diskLine(report.disk) : null

  return (
    <div data-testid="settings-diagnostics">
      <p className="set-intro">A quick look at the health of the machine this server runs on.</p>
      <div className="set-card diag-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">This server</span>
            <span className="set-hint">
              {report ? `Checked ${new Date(report.at).toLocaleTimeString()}` : loading ? 'Checking…' : 'Not checked yet'}
            </span>
          </span>
          <button
            type="button"
            className="btn"
            data-testid="diag-refresh"
            disabled={!connected || loading || probing}
            onClick={() => {
              setError(null)
              loadReport()
              loadServers(true)
            }}
          >
            Check again
          </button>
        </div>
        {error && (
          <div className="set-block">
            <p className="set-note bad" role="alert" data-testid="diag-error">
              {error}
            </p>
          </div>
        )}
        {report && (
          <>
            <Fact
              label="Claude Code"
              value={cliLine(report.claude)}
              hint={report.claude.path ?? undefined}
              tone={report.claude.path ? undefined : 'bad'}
              testId="diag-claude"
            />
            {recheck && (
              <div className="set-block">
                <p className={recheck.due ? 'set-note warn' : 'set-hint'} data-testid="diag-recheck" data-due={recheck.due}>
                  {recheck.text}
                </p>
                {recheck.due && (
                  <div className="set-actions">
                    <button type="button" className="btn small" data-testid="diag-mark" disabled={marking} onClick={markChecked}>
                      Mark as run
                    </button>
                  </div>
                )}
              </div>
            )}
            <Fact
              label="Codex"
              value={cliLine(report.codex)}
              hint={report.codex.path ?? 'Only Codex agents need it.'}
              testId="diag-codex"
            />
            <Fact
              label="Data folder"
              value={report.dataBytes === null ? 'Unknown' : formatBytes(report.dataBytes)}
              hint={report.dataDir}
              testId="diag-data"
            />
            {disk && (
              <Fact
                label="Free disk space"
                value={disk.text}
                hint="On the disk that holds the data folder."
                tone={disk.low ? 'bad' : undefined}
                testId="diag-disk"
              />
            )}
            <Fact
              label="Server uptime"
              value={formatUptime(report.serverUptimeSec)}
              hint="Since the ZumiBot server last started."
              testId="diag-uptime"
            />
            <Fact label="Machine uptime" value={formatUptime(report.hostUptimeSec)} testId="diag-host-uptime" />
          </>
        )}
      </div>
      <div className="set-card diag-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">MCP servers</span>
            <span className="set-hint">
              What Claude Code loads in your home folder. Checking starts them and runs its hooks, as a chat there would.
            </span>
          </span>
          <span className="set-value" data-testid="diag-servers-summary">
            {probing ? 'Checking…' : servers && servers.error === null ? serversSummary(servers.servers) : ''}
          </span>
        </div>
        {servers?.error && (
          <div className="set-block">
            <p className="set-note bad" data-testid="diag-servers-error">
              {servers.error}
            </p>
          </div>
        )}
        {sortServers(servers?.servers ?? []).map((s) => {
          const st = statusInfo(s.status)
          return (
            <div className="ext-row" key={`${s.source}:${s.name}`} data-testid="diag-server" data-name={s.name} data-status={s.status}>
              <div className="ext-row-main">
                <span className="ext-dot" data-tone={st.tone} aria-hidden="true" />
                <span className="set-label ext-name">{s.name}</span>
                <span className="ext-status" data-tone={st.tone}>
                  {st.label}
                </span>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
