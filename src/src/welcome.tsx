import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { getAuth, getArchiveSettings, type ArchiveSettings } from './storage'
import { APP_NAME } from './constants'
import { ARCHIVE_INVITE_TEXT, ARCHIVE_SET } from './archive-messages'
import { sendMessage } from './ui-common'

function Welcome() {
    const [connected, setConnected] = useState(false)
    const [archiveOn, setArchiveOn] = useState(false)

    useEffect(() => {
        const check = () => getAuth().then(a => setConnected(!!a))
        check()
        const id = setInterval(check, 2000) // flips to connected once you open + log into a .win tab
        return () => clearInterval(id)
    }, [])
    useEffect(() => {
        getArchiveSettings().then(s => setArchiveOn(s.on), () => {})
    }, [])

    // The background writes the setting; this page asks
    const turnOnArchive = async () => {
        const answer = await sendMessage<{ ok: boolean; settings?: ArchiveSettings } | undefined>({
            action: ARCHIVE_SET,
            on: true,
        }).catch(() => undefined)
        if (answer?.ok && answer.settings) setArchiveOn(answer.settings.on)
    }

    return (
        <div style={{ maxWidth: 560, margin: '0 auto', padding: '8px 4px' }}>
            <h1>{APP_NAME}</h1>
            <p>
                It watches <strong>your own</strong> posts and comments on the .win communities (patriots.win,
                scored.co, kotakuinaction2.win, and the other dedicated community domains) and tells you when one is
                removed — including the kind where you still see your content but everyone else sees a "removed by
                community filter" placeholder.
            </p>

            <h2>Connect your account</h2>
            <p className="muted">
                Open and log into the site once so the extension can check your content (it then keeps watching even
                with no tab open). It only reads your own content and never posts or votes for you.
            </p>
            <div className="row">
                <a href="https://patriots.win/" target="_blank" rel="noreferrer">
                    <button>Open patriots.win</button>
                </a>
                <a href="https://scored.co/" target="_blank" rel="noreferrer">
                    <button>Open scored.co</button>
                </a>
            </div>

            <div className="result" style={{ marginTop: 16 }}>
                {connected ? (
                    <>
                        <strong>✓ Connected.</strong> {APP_NAME} is now watching your posts &amp; comments.
                    </>
                ) : (
                    <>Waiting for a logged-in .win tab… (open one of the links above and log in)</>
                )}
            </div>

            <h2>Keep a private copy of comments you read (optional)</h2>
            <p className="muted">{ARCHIVE_INVITE_TEXT}</p>
            <div className="row">
                {archiveOn ? (
                    <span className="welcome-archive-on">✓ On. You can turn it off in Options.</span>
                ) : (
                    <button onClick={turnOnArchive}>Turn on</button>
                )}
            </div>
        </div>
    )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<Welcome />)
