/**
 * Settings-panel controls for the NTR blank welcome screen backdrop
 * (`src/client/panel.tsx` → 对话外观). Extracted as a small focused module so
 * `panel.tsx` stays concise while reusing its `.dwa-preference-row` / `.dwa-seg`
 * visual grammar verbatim.
 */
import type { ReactNode } from 'react'
import type { AcpHeroBackdrop, AcpHeroBackdropDensity, AcpHeroBackdropMotion, AcpHeroBackdropSize, AcpHeroBackdropStyle } from '../../protocol.ts'
import type { AcpStore, UiState } from '../store.ts'

export function HeroBackdropSettings(props: { acp: AcpStore; ui: UiState }): ReactNode {
  const { acp, ui } = props
  const backdrop = ui.heroBackdrop
  const update = (patch: Partial<AcpHeroBackdrop>): void => {
    void acp.setHeroBackdrop({ ...backdrop, ...patch })
  }

  const styleOptions: readonly { key: 'off' | AcpHeroBackdropStyle; zh: string; en: string }[] = [
    { key: 'off', zh: '关闭', en: 'Off' },
    { key: 'particles', zh: '粒子', en: 'Particles' },
    { key: 'aurora', zh: '动态流光', en: 'Aurora' },
    { key: 'constellation', zh: '星座网格', en: 'Constellation' },
  ]
  const sizeOptions: readonly { key: AcpHeroBackdropSize; zh: string; en: string }[] = [
    { key: 'compact', zh: '适中', en: 'Compact' },
    { key: 'large', zh: '偏大', en: 'Large' },
    { key: 'huge', zh: '超大', en: 'Huge' },
  ]
  const densityOptions: readonly { key: AcpHeroBackdropDensity; zh: string; en: string }[] = [
    { key: 'sparse', zh: '稀疏', en: 'Sparse' },
    { key: 'normal', zh: '适中', en: 'Balanced' },
    { key: 'dense', zh: '密集', en: 'Dense' },
  ]
  const motionOptions: readonly { key: AcpHeroBackdropMotion; zh: string; en: string }[] = [
    { key: 'calm', zh: '柔和', en: 'Calm' },
    { key: 'normal', zh: '适中', en: 'Balanced' },
    { key: 'lively', zh: '灵动', en: 'Lively' },
  ]

  const currentStyle: 'off' | AcpHeroBackdropStyle = backdrop.enabled ? backdrop.style : 'off'
  const styleDesc = !backdrop.enabled
    ? acp.label('已关闭，恢复显示官方像素鲸鱼。', 'Off — shows the host pixel whale instead.')
    : backdrop.style === 'aurora'
      ? acp.label('品牌色流体光晕在图标轮廓内缓慢流动。', 'Brand-tinted radial light flows inside the icon silhouette.')
      : backdrop.style === 'constellation'
        ? acp.label('稀疏星点织成动态连线，鼠标靠近可牵引星轨。', 'Linked star nodes with pointer tethers forming the icon.')
        : acp.label('以当前智能体图标组成的悬浮粒子云。', 'A floating particle cloud shaped like the selected agent icon.')

  return (
    <div role="group" aria-label={acp.label('欢迎页背景', 'Welcome backdrop')}>
      <div className="dwa-group-label">{acp.label('欢迎页背景', 'Welcome backdrop')}</div>
      <div className="dwa-preferences">
        <div className="dwa-preference-row is-wrap-narrow">
          <div>
            <div className="dwa-preference-label">{acp.label('欢迎页背景特效', 'Welcome backdrop effect')}</div>
            <div className="dwa-preference-copy">{styleDesc}</div>
          </div>
          <div
            className="dwa-seg"
            role="group"
            aria-label={acp.label('欢迎页背景特效', 'Welcome backdrop effect')}
          >
            {styleOptions.map(opt => (
              <button
                key={opt.key}
                type="button"
                aria-pressed={currentStyle === opt.key}
                className={currentStyle === opt.key ? 'is-on' : ''}
                onClick={() => {
                  if (opt.key === 'off') update({ enabled: false })
                  else update({ enabled: true, style: opt.key })
                }}
              >
                {acp.label(opt.zh, opt.en)}
              </button>
            ))}
          </div>
        </div>

        {backdrop.enabled && (
          <>
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('图标大小', 'Backdrop size')}</div>
                <div className="dwa-preference-copy">{acp.label('控制背景图标在欢迎页中的占比。', 'Controls how large the backdrop icon spans.')}</div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('图标大小', 'Backdrop size')}>
                {sizeOptions.map(opt => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={backdrop.size === opt.key}
                    className={backdrop.size === opt.key ? 'is-on' : ''}
                    onClick={() => update({ size: opt.key })}
                  >
                    {acp.label(opt.zh, opt.en)}
                  </button>
                ))}
              </div>
            </div>

            {backdrop.style !== 'aurora' && (
              <div className="dwa-preference-row">
                <div>
                  <div className="dwa-preference-label">
                    {backdrop.style === 'constellation'
                      ? acp.label('星点密度', 'Star density')
                      : acp.label('粒子密度', 'Particle density')}
                  </div>
                  <div className="dwa-preference-copy">
                    {backdrop.style === 'constellation'
                      ? acp.label('调整星点与连线网的疏密程度。', 'Controls how many star nodes form the mesh.')
                      : acp.label('调整构成图标的粒子数量。', 'Controls how many particles form the icon.')}
                  </div>
                </div>
                <div
                  className="dwa-seg"
                  role="group"
                  aria-label={backdrop.style === 'constellation'
                    ? acp.label('星点密度', 'Star density')
                    : acp.label('粒子密度', 'Particle density')}
                >
                  {densityOptions.map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={backdrop.density === opt.key}
                      className={backdrop.density === opt.key ? 'is-on' : ''}
                      onClick={() => update({ density: opt.key })}
                    >
                      {acp.label(opt.zh, opt.en)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('动态幅度', 'Motion intensity')}</div>
                <div className="dwa-preference-copy">{acp.label('调节流动速度、漂浮幅度与鼠标互动范围。', 'Adjusts drift speed, amplitude, and pointer response.')}</div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('动态幅度', 'Motion intensity')}>
                {motionOptions.map(opt => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={backdrop.motion === opt.key}
                    className={backdrop.motion === opt.key ? 'is-on' : ''}
                    onClick={() => update({ motion: opt.key })}
                  >
                    {acp.label(opt.zh, opt.en)}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
