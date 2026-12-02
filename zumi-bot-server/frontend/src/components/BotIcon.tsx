import { useEffect, useId, useState, type CSSProperties } from 'react'
import { EYE_SHIFT, eyeCentres, SHAPE_PATHS, ZUMI_PATHS } from '../botShapes'
import { bobTiming, botFill, nextTilt, officeColors, shapeOf, TILT_EVERY_MS } from '../state/bot'

// The shapes are drawn in a 100 box; this places them in the 1024 view box the bob and tilt origins (styles/bot-icon.css) use,
// with room left so a tilted, bobbing icon is not clipped.
const PLACE = 'translate(62 62) scale(9)'

// A closed eye: a short downward curve as wide as the eye, in the 100 box.
const closedEye = (x: number, y: number, w: number): string => `M${x - w / 2} ${y} q${w / 2} ${w * 0.55} ${w} 0`

export function BotIcon({
  icon,
  color,
  working,
  size,
  builtIn = false,
  look,
  asleep = false
}: {
  icon: string | null
  color: string | null
  working: boolean
  size: number
  builtIn?: boolean
  /** 'office': a pale body with the eyes drawn on it in the full color (Mission Control). Unset: one color, eyes as holes. */
  look?: 'office'
  /** Office look only: closed-eye arcs and a slow breathe. A working icon is never asleep. */
  asleep?: boolean
}) {
  const [timing] = useState(() => bobTiming(Math.random))
  // useId's characters are not all safe inside url(#…).
  const maskId = `bot-eyes-${useId().replace(/[^\w-]/g, '')}`
  const [tilt, setTilt] = useState(0)

  useEffect(() => {
    if (!working) {
      setTilt(0)
      return
    }
    const id = setInterval(() => {
      // Checked per tick so enabling reduce-motion mid-work stops the tilt.
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setTilt(0)
      else setTilt((t) => nextTilt(t, Math.random))
    }, TILT_EVERY_MS)
    return () => clearInterval(id)
  }, [working])

  // Zumi Bot always has its own shape and color. Otherwise the agent's color, or the text color without one.
  const fill = botFill(color, builtIn)
  const shape = builtIn ? ZUMI_PATHS : SHAPE_PATHS[shapeOf(icon)]
  const sleeping = look === 'office' && asleep && !working
  const office = look === 'office' ? officeColors(color, builtIn) : null
  const style = { '--bob-duration': timing.duration, '--bob-delay': timing.delay, '--eye-shift': `${EYE_SHIFT}px` } as CSSProperties

  return (
    <svg
      // Not `working`: that is a thread rule (a flex row aligned to the start), which pinned a working icon to the top of
      // its tile in every flex parent.
      className={working ? 'bot bot-working' : sleeping ? 'bot bot-asleep' : 'bot'}
      viewBox="0 0 1024 1024"
      width={size}
      height={size}
      aria-hidden="true"
      style={style}
    >
      <g className="bot-bob">
        <g className="bot-tilt" style={{ transform: `rotate(${tilt}deg)` }}>
          <g transform={PLACE}>
            {office ? (
              <>
                <path d={shape.body} fill={office.body} fillRule="evenodd" />
                {sleeping ? (
                  <path
                    d={eyeCentres(shape)
                      .map((e) => closedEye(e.x, e.y, e.w))
                      .join(' ')}
                    fill="none"
                    stroke={office.eyes}
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
                ) : (
                  // A drawn shape, not holes, so the working glance moves it directly.
                  <path className="bot-eyes" d={shape.eyes} fill={office.eyes} />
                )}
              </>
            ) : !working ? (
              <path d={`${shape.body} ${shape.eyes}`} fill={fill} fillRule="evenodd" />
            ) : shape.filledEyes ? (
              <>
                <path d={shape.body} fill={fill} fillRule="evenodd" />
                <path className="bot-eyes" d={shape.eyes} fill={fill} />
              </>
            ) : (
              // The eyes are holes, so a moving eye is a moving cut: a mask, not a shape drawn in the background's color,
              // since the background differs per row, hover and theme. Only a working icon pays for the mask.
              <>
                <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
                  <rect width="100" height="100" fill="white" />
                  <path className="bot-eyes" d={shape.eyes} fill="black" />
                </mask>
                <path d={shape.body} fill={fill} fillRule="evenodd" mask={`url(#${maskId})`} />
              </>
            )}
          </g>
        </g>
      </g>
    </svg>
  )
}
