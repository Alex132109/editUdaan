(function () {
  var header = document.querySelector('.site-header')
  var toggle = document.querySelector('.nav-toggle')
  if (header && toggle) {
    toggle.addEventListener('click', function () {
      var open = header.classList.toggle('menu-open')
      toggle.setAttribute('aria-expanded', String(open))
    })
    header.querySelectorAll('.main-nav a').forEach(function (link) {
      link.addEventListener('click', function () {
        header.classList.remove('menu-open')
        toggle.setAttribute('aria-expanded', 'false')
      })
    })
  }

  document.querySelectorAll('[data-year]').forEach(function (el) {
    el.textContent = String(new Date().getFullYear())
  })

  if (!('IntersectionObserver' in window)) return
  var targets = document.querySelectorAll(
    '.feature-card, .showcase-copy, .showcase .mock, .logos, .quote-band, .cta-inner, .footer-grid',
  )
  targets.forEach(function (el) {
    el.style.opacity = '0'
    el.style.transform = 'translateY(18px)'
    el.style.transition = 'opacity .7s ease, transform .7s cubic-bezier(.2,.7,.2,1)'
  })
  var observer = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return
        entry.target.style.opacity = '1'
        entry.target.style.transform = 'translateY(0)'
        observer.unobserve(entry.target)
      })
    },
    { threshold: 0.12 },
  )
  targets.forEach(function (el) {
    observer.observe(el)
  })
})()
