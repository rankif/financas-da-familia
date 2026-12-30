// Melhorias opcionais: sem JavaScript, tudo continua funcionando.
for (const b of document.querySelectorAll('[data-mostrar]')) {
  const campo = document.getElementById(b.dataset.mostrar)
  b.hidden = false
  b.onclick = () => {
    const ver = campo.type === 'password'
    campo.type = ver ? 'text' : 'password'
    b.setAttribute('aria-pressed', ver)
    b.textContent = ver ? 'Ocultar' : 'Mostrar'
  }
}
for (const b of document.querySelectorAll('[data-copiar]')) {
  b.hidden = false
  b.onclick = async () => {
    const texto = document.getElementById(b.dataset.copiar).textContent
    try {
      await navigator.clipboard.writeText(b.dataset.copiar === 'chave' ? texto.replaceAll(' ', '') : texto)
      b.textContent = 'Copiado'
    } catch { b.textContent = 'Selecione e copie' }
  }
}
