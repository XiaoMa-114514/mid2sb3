// ==UserScript==
// @name         MidiShowDownload
// @namespace    MidiShowDownload
// @version      0.4.2
// @description  MidiShow免积分下载
// @author       LgCookie、诺言Promise
// @match        https://www.midishow.com/midi/*
// @match        https://www.midishow.com/zh-tw/midi/*
// @match        https://www.midishow.com/en/midi/*
// @grant        GM_addStyle
// ==/UserScript==

;(function () {
  'use strict'

  const NAME = '免费下载'
  const BTN_ATTR = 'data-midishowdownload-btn'
  const AUTO_DOWNLOAD = false
  const AUTO_RETRY_ON_PLAY = true
  let cachedDataURL = null
  let downloadedKey = null

  function pageKey() {
    const e = $('.ms-player-container')
    const id = e.data('id') || location.pathname.split('/').pop() || 'midi'
    const title = e.find('h1.pl-md-player').text().trim() || document.title || ''
    return `${id}::${title}`
  }

  function transformData(str) {
    const arr = new Uint8Array(str.length)
    for (let i = 0; i < str.length; i++) arr[i] = str.charCodeAt(i)
    return arr
  }

  function openSaveDialog(url, filename) {
    const el = document.createElement('a')
    el.href = url
    el.download = filename
    el.target = '_blank'
    el.rel = 'noopener'
    document.body.appendChild(el)
    el.click()
    el.remove()
  }

  function currentFilename() {
    const e = $('.ms-player-container')
    const id = e.data('id') || location.pathname.split('/').pop() || 'midi'
    const title = e.find('h1.pl-md-player').text().trim() || 'midi'
    return `${id} - ${title}.mid`.replace(/[\\/:*?"<>|]/g, '_')
  }

  function handleCaptured(data) {
    const blob = new Blob([transformData(data)], { type: 'audio/midi' })
    const url = URL.createObjectURL(blob)
    if (cachedDataURL) URL.revokeObjectURL(cachedDataURL)
    cachedDataURL = url

    const key = pageKey()
    const isNew = key !== downloadedKey
    PNotify.success(`[${NAME}] 成功`)

    if (AUTO_DOWNLOAD && isNew) {
      downloadedKey = key
      setTimeout(() => {
        try {
          openSaveDialog(cachedDataURL, currentFilename())
          PNotify.success(`[${NAME}] 已自动触发下载`)
        } catch (err) {
          PNotify.error(`[${NAME}] 自动下载失败`)
        }
      }, 300)
    }
  }

  const originalSMF = JZZ.MIDI.SMF
  const patchedSMF = function (data) {
    try { handleCaptured(data) } catch (_) {}
    return originalSMF.apply(this, [data])
  }
  patchedSMF.prototype = originalSMF.prototype
  JZZ.MIDI.SMF = patchedSMF

  try {
    Object.defineProperty(JZZ.MIDI, 'SMF', {
      configurable: true,
      get () { return patchedSMF },
      set (v) { originalSMF = v; patchedSMF.prototype = v.prototype }
    })
  } catch (_) {}

  async function manualDownload() {
    if (!cachedDataURL) {
      const e = $('.ms-player-container')
      const player = e.JzzPlayer().data('plugin_JzzPlayer')
      if (player) await player.loadUrl()
    }
    if (!cachedDataURL) {
      PNotify.error(`[${NAME}] 失败`)
      return
    }
    openSaveDialog(cachedDataURL, currentFilename())
  }

  function setupUI() {
    const downloadArea =
      document.getElementById('download') ||
      document.querySelector('.ms-player-container .download') ||
      document.querySelector('.ms-player-container')
    if (!downloadArea) return
    if (downloadArea.querySelector(`[${BTN_ATTR}]`)) return

    const btns = Array.from(downloadArea.querySelectorAll('a, button'))
    const originalDownBtn =
      btns.find(b =>
        /download|下载/i.test(
          (b.textContent || '') + ' ' + (b.className || '') + ' ' + (b.getAttribute('href') || '')
        )
      ) ||
      btns.find(b => b.querySelector('.fa-download, .fa-solid.fa-download, [class*="download"]')) ||
      downloadArea.firstElementChild

    if (!originalDownBtn) return

    GM_addStyle(`
      [${BTN_ATTR}] { margin-left:.25rem; margin-right:.25rem; }
      [${BTN_ATTR}-badge]{ font-size:12px; opacity:.85; margin-left:.35rem; }
    `)

    const wrap = document.createElement('span')
    wrap.setAttribute(BTN_ATTR, '1')

    const btn = document.createElement('a')
    btn.href = 'javascript:void(0)'
    btn.className = originalDownBtn.className || 'btn btn-primary btn-sm'
    btn.classList.remove('disabled')
    btn.innerHTML = `<span class="fa fa-download"></span> ${NAME}`
    btn.addEventListener('click', async () => {
      const old = btn.innerHTML
      btn.classList.add('disabled')
      btn.innerHTML = `<span class="fa fa-spinner fa-spin"></span> 下载中…`
      try { await manualDownload() }
      catch (e) { PNotify.error(`[${NAME}] ${e}`) }
      finally { btn.classList.remove('disabled'); btn.innerHTML = old }
    })

    const badge = document.createElement('span')
    badge.setAttribute(`${BTN_ATTR}-badge`, '1')
    badge.textContent = cachedDataURL ? '已截获' : '等待截获…'

    wrap.appendChild(btn)
    wrap.appendChild(badge)
    originalDownBtn.parentNode.insertBefore(wrap, originalDownBtn)
  }

  function updateBadge(text) {
    const b = document.querySelector(`[${BTN_ATTR}-badge]`)
    if (b) b.textContent = text
  }

  const _handleCaptured = handleCaptured
  handleCaptured = function (data) {
    _handleCaptured(data)
    updateBadge('已截获')
  }

  window.addEventListener('load', setupUI)
  document.addEventListener('pjax:complete', setupUI)
  document.addEventListener('turbolinks:load', setupUI)
  new MutationObserver(() => {
    if (document.querySelector('.ms-player-container') &&
        !document.querySelector(`[${BTN_ATTR}]`)) setupUI()
  }).observe(document.body, { childList: true, subtree: true })
})()