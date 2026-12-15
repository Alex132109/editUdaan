;(function () {
  if (window.__LIVEGRID_OVERLAY__) return
  window.__LIVEGRID_OVERLAY__ = true

  var state = {
    mode: 'interact',
    grid: { on: false, size: 16, snap: true },
    placement: null,
    selected: null,
    editing: null,
    hover: null,
    drag: null,
    resize: null,
  }

  var ui = {}
  var GRID_Z = 2147483600
  var OUTLINE_Z = 2147483601

  function post(type, payload) {
    try {
      window.parent.postMessage({ source: 'livegrid', type: type, payload: payload || {} }, '*')
    } catch (error) {
      // ignore
    }
  }

  function isOwnUi(el) {
    return el && el.closest && el.closest('[data-lg-ui]')
  }

  function ensureUi() {
    if (ui.grid) return

    ui.grid = document.createElement('div')
    ui.grid.setAttribute('data-lg-ui', 'grid')
    Object.assign(ui.grid.style, {
      position: 'fixed',
      inset: '0',
      zIndex: String(GRID_Z),
      pointerEvents: 'none',
      display: 'none',
      backgroundImage:
        'linear-gradient(to right, rgba(198,255,94,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(198,255,94,0.16) 1px, transparent 1px)',
      backgroundSize: '16px 16px',
    })

    ui.hover = document.createElement('div')
    ui.hover.setAttribute('data-lg-ui', 'hover')
    Object.assign(ui.hover.style, {
      position: 'fixed',
      zIndex: String(OUTLINE_Z),
      pointerEvents: 'none',
      border: '1px solid rgba(198,255,94,0.75)',
      background: 'rgba(198,255,94,0.06)',
      borderRadius: '2px',
      display: 'none',
    })

    ui.outline = document.createElement('div')
    ui.outline.setAttribute('data-lg-ui', 'outline')
    Object.assign(ui.outline.style, {
      position: 'fixed',
      zIndex: String(OUTLINE_Z),
      pointerEvents: 'none',
      border: '2px solid #c6ff5e',
      boxShadow: '0 0 0 1px rgba(0,0,0,0.55), 0 0 0 99999px rgba(0,0,0,0.02)',
      borderRadius: '2px',
      display: 'none',
    })

    ui.handle = document.createElement('div')
    ui.handle.setAttribute('data-lg-ui', 'handle')
    Object.assign(ui.handle.style, {
      position: 'fixed',
      zIndex: '2147483647',
      width: '12px',
      height: '12px',
      background: '#c6ff5e',
      border: '2px solid #0a0d05',
      borderRadius: '3px',
      cursor: 'nwse-resize',
      display: 'none',
      boxShadow: '0 1px 4px rgba(0,0,0,0.5)',
    })

    ui.label = document.createElement('div')
    ui.label.setAttribute('data-lg-ui', 'label')
    Object.assign(ui.label.style, {
      position: 'fixed',
      zIndex: '2147483647',
      pointerEvents: 'none',
      background: '#c6ff5e',
      color: '#0c1202',
      font: '600 11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      padding: '2px 6px',
      borderRadius: '4px',
      whiteSpace: 'nowrap',
      display: 'none',
      maxWidth: '60vw',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
    })

    ui.tip = document.createElement('div')
    ui.tip.setAttribute('data-lg-ui', 'tip')
    Object.assign(ui.tip.style, {
      position: 'fixed',
      zIndex: '2147483647',
      pointerEvents: 'none',
      background: '#0b0e08',
      border: '1px solid rgba(198,255,94,0.4)',
      color: '#d9ffa2',
      font: '600 11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      padding: '3px 7px',
      borderRadius: '4px',
      whiteSpace: 'nowrap',
      display: 'none',
      boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
    })

    var style = document.createElement('style')
    style.setAttribute('data-lg-ui', 'style')
    style.textContent =
      'html.__lg-edit, html.__lg-edit * { cursor: default !important; user-select: none !important; -webkit-user-select: none !important; }' +
      'html.__lg-place, html.__lg-place * { cursor: crosshair !important; }' +
      'html.__lg-text, html.__lg-text * { cursor: text !important; user-select: text !important; -webkit-user-select: text !important; }' +
      '[data-lg-ui]{ box-sizing: border-box !important; }'

    ;[ui.grid, ui.hover, ui.outline, ui.handle, ui.label, ui.tip, style].forEach(function (el) {
      ;(document.body || document.documentElement).appendChild(el)
    })

    ui.handle.addEventListener('pointerdown', onResizeStart)
    window.addEventListener('scroll', function () {
      refreshSelectionUi()
    }, true)
    window.addEventListener('resize', function () {
      refreshSelectionUi()
    })
    window.addEventListener('message', onParentMessage)
    document.addEventListener('mousemove', onMouseMove, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('click', onClick, true)
    document.addEventListener('dblclick', onDoubleClick, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('submit', swallow, true)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)

    post('lg:ready', { title: document.title, url: location.href })
  }

  function applyChrome() {
    var root = document.documentElement
    root.classList.toggle('__lg-edit', state.mode === 'edit' && !state.editing)
    root.classList.toggle('__lg-place', state.mode === 'edit' && !!state.placement && !state.editing)
    root.classList.toggle('__lg-text', !!state.editing)
    if (ui.grid) {
      ui.grid.style.display = state.grid.on ? 'block' : 'none'
      ui.grid.style.backgroundSize = state.grid.size + 'px ' + state.grid.size + 'px'
    }
    if (state.mode !== 'edit') {
      hideUi()
    } else if (state.selected) {
      refreshSelectionUi()
    }
  }

  function hideUi() {
    if (!ui.outline) return
    ui.hover.style.display = 'none'
    ui.outline.style.display = 'none'
    ui.handle.style.display = 'none'
    ui.label.style.display = 'none'
    ui.tip.style.display = 'none'
  }

  function rectOf(el) {
    return el.getBoundingClientRect()
  }

  function labelFor(el) {
    var tag = el.tagName.toLowerCase()
    var cls = ''
    if (el.classList) {
      var names = Array.prototype.slice.call(el.classList).filter(function (name) {
        return name.indexOf('__lg') !== 0
      })
      if (names.length) cls = '.' + names.slice(0, 2).join('.')
    }
    var id = el.id ? '#' + el.id : ''
    return tag + id + cls
  }

  function refreshSelectionUi() {
    if (!state.selected || state.mode !== 'edit') return
    var el = state.selected
    if (!document.documentElement.contains(el)) {
      state.selected = null
      hideUi()
      return
    }
    var rect = rectOf(el)
    if (!rect.width && !rect.height) {
      hideUi()
      return
    }
    ui.outline.style.display = 'block'
    ui.outline.style.left = rect.left + 'px'
    ui.outline.style.top = rect.top + 'px'
    ui.outline.style.width = rect.width + 'px'
    ui.outline.style.height = rect.height + 'px'

    ui.handle.style.display = 'block'
    ui.handle.style.left = rect.right - 7 + 'px'
    ui.handle.style.top = rect.bottom - 7 + 'px'

    ui.label.style.display = 'block'
    ui.label.textContent = labelFor(el)
    var top = rect.top - 22
    if (top < 4) top = rect.bottom + 4
    ui.label.style.left = Math.max(4, rect.left) + 'px'
    ui.label.style.top = top + 'px'
  }

  function drawHover(el) {
    if (!el || state.mode !== 'edit') return
    var rect = rectOf(el)
    ui.hover.style.display = 'block'
    ui.hover.style.left = rect.left + 'px'
    ui.hover.style.top = rect.top + 'px'
    ui.hover.style.width = rect.width + 'px'
    ui.hover.style.height = rect.height + 'px'
  }

  function describe(el) {
    var rect = el.getBoundingClientRect()
    var styles = getComputedStyle(el)
    var parent = el.parentElement
    var path = []
    var node = el
    var guard = 0
    while (node && node !== document.documentElement && guard < 6) {
      path.unshift(node.tagName.toLowerCase())
      node = node.parentElement
      guard++
    }
    return {
      selector: cssPath(el),
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      classes: el.classList
        ? Array.prototype.slice.call(el.classList).filter(function (name) {
            return name.indexOf('__lg') !== 0
          })
        : [],
      text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 160),
      html: (el.outerHTML || '').slice(0, 700),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      parentSelector: parent ? cssPath(parent) : '',
      parentDisplay: parent ? getComputedStyle(parent).display : '',
      parentTag: parent ? parent.tagName.toLowerCase() : '',
      path: path,
      position: styles.position,
      display: styles.display,
    }
  }

  function cssPath(el) {
    if (!(el instanceof Element)) return ''
    if (el.id) {
      var idSelector = '#' + CSS.escape(el.id)
      try {
        if (document.querySelectorAll(idSelector).length === 1) return idSelector
      } catch (error) {
        // fall through
      }
    }
    var parts = []
    var node = el
    var guard = 0
    while (node && node.nodeType === 1 && node !== document.documentElement && guard < 10) {
      var part = node.tagName.toLowerCase()
      if (node.classList) {
        var names = Array.prototype.slice.call(node.classList).filter(function (name) {
          return name.indexOf('__lg') !== 0 && name.length < 40
        })
        if (names.length) part += '.' + names.slice(0, 2).map(function (n) { return CSS.escape(n) }).join('.')
      }
      var parent = node.parentElement
      if (parent) {
        var siblings = Array.prototype.filter.call(parent.children, function (child) {
          return child.tagName === node.tagName
        })
        if (siblings.length > 1) {
          part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
        }
      }
      parts.unshift(part)
      var candidate = parts.join(' > ')
      try {
        if (document.querySelectorAll(candidate).length === 1) return candidate
      } catch (error) {
        // keep building
      }
      node = parent
      guard++
    }
    return parts.join(' > ')
  }

  function interactiveTarget(event) {
    var el = event.target
    if (!el || el.nodeType !== 1) return null
    if (isOwnUi(el)) return null
    if (el === document.documentElement || el === document.body) return null
    return el
  }

  function onMouseMove(event) {
    if (state.mode !== 'edit' || state.drag || state.resize || state.editing) return
    var el = interactiveTarget(event)
    if (!el) {
      ui.hover.style.display = 'none'
      return
    }
    drawHover(el)
    if (state.selected && el === state.selected) ui.hover.style.display = 'none'
  }

  function onClick(event) {
    if (state.mode !== 'edit') return
    if (isOwnUi(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    if (state.placement || state.drag || state.resize || state.editing) return
    var el = interactiveTarget(event)
    if (!el) return
    select(el)
  }

  function select(el) {
    state.selected = el
    if (ui.hover) ui.hover.style.display = 'none'
    refreshSelectionUi()
    post('lg:selected', { element: describe(el) })
  }

  function onPointerDown(event) {
    if (state.mode !== 'edit' || state.editing) return
    if (isOwnUi(event.target)) return
    if (event.button !== 0) return
    var el = interactiveTarget(event)
    if (!el) return
    if (state.placement) {
      event.preventDefault()
      event.stopPropagation()
      handlePlacement(el, event)
      return
    }
    if (state.selected !== el) {
      select(el)
    }
    state.drag = {
      el: el,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
      moved: false,
      pointerId: event.pointerId,
    }
    event.preventDefault()
  }

  function onPointerMove(event) {
    if (state.resize) {
      performResize(event)
      return
    }
    var drag = state.drag
    if (!drag) return
    var dx = event.clientX - drag.startX
    var dy = event.clientY - drag.startY
    if (!drag.moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return
    drag.moved = true
    if (state.grid.snap && state.grid.size > 1) {
      dx = Math.round(dx / state.grid.size) * state.grid.size
      dy = Math.round(dy / state.grid.size) * state.grid.size
    }
    drag.dx = dx
    drag.dy = dy
    drag.el.style.translate = dx + 'px ' + dy + 'px'
    var rect = rectOf(drag.el)
    ui.outline.style.display = 'block'
    ui.outline.style.left = rect.left + 'px'
    ui.outline.style.top = rect.top + 'px'
    ui.outline.style.width = rect.width + 'px'
    ui.outline.style.height = rect.height + 'px'
    ui.handle.style.display = 'none'
    ui.label.style.display = 'none'
    ui.tip.style.display = 'block'
    ui.tip.textContent = (dx >= 0 ? '+' + dx : dx) + ' x ' + (dy >= 0 ? '+' + dy : dy)
    ui.tip.style.left = Math.max(4, rect.left) + 'px'
    ui.tip.style.top = Math.max(4, rect.top - 26) + 'px'
  }

  function onPointerUp() {
    if (state.resize) {
      finishResize()
      return
    }
    var drag = state.drag
    if (!drag) return
    state.drag = null
    if (drag.moved && (drag.dx !== 0 || drag.dy !== 0)) {
      var dropParent = drag.el.parentElement
      var computed = getComputedStyle(drag.el)
      var baseLeft = parseFloat(computed.left)
      var baseTop = parseFloat(computed.top)
      if (!isFinite(baseLeft)) baseLeft = 0
      if (!isFinite(baseTop)) baseTop = 0
      var positioned = computed.position && computed.position !== 'static'
      var offsetX = (positioned ? baseLeft : 0) + drag.dx
      var offsetY = (positioned ? baseTop : 0) + drag.dy
      // Describe before applying the final inline offset so the source writer
      // still sees the element's original positioning mode.
      var info = describe(drag.el)
      drag.el.style.translate = ''
      if (!positioned) drag.el.style.position = 'relative'
      drag.el.style.left = offsetX + 'px'
      drag.el.style.top = offsetY + 'px'
      post('lg:move', {
        element: info,
        delta: { x: drag.dx, y: drag.dy },
        offset: { x: offsetX, y: offsetY },
        dropParent: dropParent ? describe(dropParent) : null,
        gridSize: state.grid.size,
      })
    } else {
      drag.el.style.translate = ''
    }
    refreshSelectionUi()
    ui.tip.style.display = 'none'
  }

  function onResizeStart(event) {
    if (state.mode !== 'edit' || !state.selected) return
    event.preventDefault()
    event.stopPropagation()
    var rect = rectOf(state.selected)
    state.resize = {
      el: state.selected,
      startX: event.clientX,
      startY: event.clientY,
      startW: rect.width,
      startH: rect.height,
      width: rect.width,
      height: rect.height,
      info: describe(state.selected),
    }
  }

  function performResize(event) {
    var resize = state.resize
    if (!resize) return
    var width = Math.max(8, Math.round(resize.startW + (event.clientX - resize.startX)))
    var height = Math.max(8, Math.round(resize.startH + (event.clientY - resize.startY)))
    if (state.grid.snap && state.grid.size > 1) {
      width = Math.round(width / state.grid.size) * state.grid.size
      height = Math.round(height / state.grid.size) * state.grid.size
    }
    resize.width = width
    resize.height = height
    resize.el.style.width = width + 'px'
    resize.el.style.height = height + 'px'
    refreshSelectionUi()
    ui.tip.style.display = 'block'
    ui.tip.textContent = width + ' × ' + height
    var rect = rectOf(resize.el)
    ui.tip.style.left = Math.max(4, rect.left) + 'px'
    ui.tip.style.top = Math.max(4, rect.top - 26) + 'px'
  }

  function finishResize() {
    var resize = state.resize
    if (!resize) return
    state.resize = null
    // Keep the resized box on screen instead of clearing it and forcing a
    // full preview reload.
    resize.el.style.width = resize.width + 'px'
    resize.el.style.height = resize.height + 'px'
    resize.el.style.boxSizing = 'border-box'
    if (resize.width > resize.startW + 1) resize.el.style.maxWidth = 'none'
    if (resize.height > resize.startH + 1) resize.el.style.maxHeight = 'none'
    var display = resize.info && resize.info.display ? resize.info.display : getComputedStyle(resize.el).display
    if (display.indexOf('inline') === 0 && display !== 'inline-block') {
      resize.el.style.display = 'inline-block'
    }
    post('lg:resize', {
      element: resize.info || describe(resize.el),
      width: resize.width,
      height: resize.height,
    })
    ui.tip.style.display = 'none'
    refreshSelectionUi()
  }

  function handlePlacement(el, event) {
    var rect = rectOf(el)
    var display = getComputedStyle(el).display
    var looksLikeContainer = /flex|grid|block/.test(display) && el.children.length > 0
    var position = 'inside'
    if (!looksLikeContainer) {
      position = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
    }
    post('lg:place', {
      target: describe(el),
      position: position,
      point: { x: event.clientX, y: event.clientY },
    })
    state.placement = null
    applyChrome()
  }

  function onDoubleClick(event) {
    if (state.mode !== 'edit' || state.placement) return
    if (isOwnUi(event.target)) return
    var el = interactiveTarget(event)
    if (!el) return
    var onlyText = Array.prototype.every.call(el.childNodes, function (node) {
      return node.nodeType === 3 || node.nodeType === 8
    })
    if (!onlyText && el.children.length > 0) return
    event.preventDefault()
    event.stopPropagation()
    startTextEdit(el)
  }

  function startTextEdit(el) {
    if (state.editing) return
    state.editing = { el: el, oldText: el.textContent || '' }
    el.setAttribute('contenteditable', 'plaintext-only')
    el.style.outline = '2px dashed rgba(198,255,94,0.8)'
    el.style.outlineOffset = '2px'
    el.focus()
    var range = document.createRange()
    range.selectNodeContents(el)
    var selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    applyChrome()
  }

  function commitTextEdit() {
    var editing = state.editing
    if (!editing) return
    state.editing = null
    var el = editing.el
    el.removeAttribute('contenteditable')
    el.style.outline = ''
    el.style.outlineOffset = ''
    var newText = (el.textContent || '').trim()
    if (newText && newText !== editing.oldText.trim()) {
      // Strip the preview proxy prefix so the server can find the page's source file.
      var pagePath = location.pathname.replace(/^\/p\/[^/]+/, '') || '/'
      post('lg:text', {
        element: describe(el),
        oldText: editing.oldText.trim(),
        newText: newText,
        pagePath: pagePath,
      })
    }
    applyChrome()
    if (state.selected) refreshSelectionUi()
  }

  function cancelTextEdit() {
    var editing = state.editing
    if (!editing) return
    editing.el.textContent = editing.oldText
    state.editing = null
    editing.el.removeAttribute('contenteditable')
    editing.el.style.outline = ''
    editing.el.style.outlineOffset = ''
    applyChrome()
  }

  function onKeyDown(event) {
    if (state.editing) {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancelTextEdit()
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        commitTextEdit()
      }
      return
    }
    if (event.key === 'Escape' && state.mode === 'edit') {
      state.selected = null
      hideUi()
      post('lg:selection-cleared', {})
    }
  }

  function swallow(event) {
    if (state.mode === 'edit') {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  function onParentMessage(event) {
    if (event.source !== window.parent) return
    var data = event.data
    if (!data || data.source !== 'livegrid-editor') return
    if (data.type === 'lg:config') {
      var config = data.payload || {}
      if (config.mode === 'edit' || config.mode === 'interact') state.mode = config.mode
      if (config.grid) {
        state.grid.on = !!config.grid.on
        state.grid.size = Math.max(2, Math.min(96, Number(config.grid.size) || 16))
        state.grid.snap = !!config.grid.snap
      }
      state.placement = config.placement || null
      if (state.mode !== 'edit') {
        state.selected = null
        state.editing = null
      }
      applyChrome()
      post('lg:config-applied', { mode: state.mode })
    } else if (data.type === 'lg:clear-selection') {
      state.selected = null
      hideUi()
    } else if (data.type === 'lg:reload') {
      window.location.reload()
    } else if (data.type === 'lg:ping') {
      post('lg:ready', { title: document.title, url: location.href })
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureUi)
  } else {
    ensureUi()
  }
})()

