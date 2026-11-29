// The gallery's cards, built from zumi-bot-gallery/ by galleryCardsPlugin (src/galleryPlugin.ts), sorted by sortCards.
declare module 'virtual:gallery-cards' {
  const cards: import('./gallery.ts').GalleryCard[]
  export default cards
}
