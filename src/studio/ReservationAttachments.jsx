import { useEffect, useRef, useState } from 'react';
import { publicReservationGallery, reservationPhotoUrl } from '../../lib/studio/reservation-media-data.mjs';
import './reservation-attachments.css';

const valueText = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const photos = publicReservationGallery;

function Photo({ photo, title, variant = 'gallery' }) {
  const [failed, setFailed] = useState([]);
  const preferred = reservationPhotoUrl(photo, variant), original = photo?.originalUrl || photo?.url;
  const source = [preferred, original].find(url => url && !failed.includes(url));
  return <div className="reservation-photo-frame">
    {photo && source
      ? <img src={source} alt={photo.alt || title} loading="lazy" decoding="async" referrerPolicy="no-referrer" style={{ objectFit: 'contain' }} onError={() => setFailed(previous => [...previous, source])} />
      : <div className="reservation-photo-fallback" role="img" aria-label={`Foto no disponible de ${title}`}>
        <span aria-hidden="true">▧</span><span>Foto no disponible</span><small>{title}</small>
      </div>}
  </div>;
}

function CardPhotos({ images, title }) {
  const available = photos(images), [index, setIndex] = useState(0);
  const current = Math.min(index, Math.max(0, available.length - 1));
  return <div className="reservation-card-photos" role="group" aria-label={`Fotos de ${title}`}>
    <Photo key={available[current]?.url || 'missing'} photo={available[current]} title={title} variant="thumbnail" />
    {available.length > 1 && <div className="reservation-photo-controls">
      <button type="button" onClick={() => setIndex(current - 1)} disabled={current === 0} aria-label={`Foto anterior de ${title}`}>‹</button>
      <span aria-live="polite">Foto {current + 1} de {available.length}</span>
      <button type="button" onClick={() => setIndex(current + 1)} disabled={current === available.length - 1} aria-label={`Foto siguiente de ${title}`}>›</button>
    </div>}
  </div>;
}

function Actions({ actions, onAction, disabled, page = false }) {
  const allowed = page ? ['page'] : ['select', 'gallery'];
  return <div className={page ? 'reservation-page-actions' : 'reservation-card-actions'}>
    {(Array.isArray(actions) ? actions : []).filter(action => allowed.includes(action?.type)).map((action, index) =>
      <button key={`${action.type}:${action.id || action.page || index}`} type="button" data-reservation-action={action.type}
        className={action.type === 'select' ? 'reservation-select' : ''} disabled={disabled || typeof onAction !== 'function'} aria-label={valueText(action.label) || undefined}
        onClick={() => { if (!disabled && typeof onAction === 'function') onAction(action); }}>
        {action.type === 'select' ? 'Elegir' : action.type === 'gallery' ? 'Más fotos' : valueText(action.label) || 'Ver otras opciones'}
      </button>)}
  </div>;
}

function Carousel({ attachment, onAction, disabled }) {
  const items = (Array.isArray(attachment.items) ? attachment.items : []).filter(item => item && typeof item === 'object').slice(0, 10);
  const track = useRef(null), [edges, setEdges] = useState({ start: true, end: items.length <= 1 });
  const updateEdges = () => {
    const node = track.current;
    if (node) setEdges({ start: node.scrollLeft <= 2, end: node.scrollLeft + node.clientWidth >= node.scrollWidth - 2 });
  };
  useEffect(() => {
    updateEdges();
    const node = track.current;
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(updateEdges) : null;
    if (node) observer?.observe(node);
    return () => observer?.disconnect();
  }, [items.length]);
  function scroll(direction) {
    const node = track.current;
    if (node) node.scrollBy({ left: direction * node.clientWidth * .9, behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  if (!items.length) return null;
  const page = Number.isInteger(attachment.page) && attachment.page >= 0 ? attachment.page : 0;
  const total = Number.isInteger(attachment.total) && attachment.total >= items.length ? attachment.total : items.length;
  const first = page * 10 + 1, last = Math.min(first + items.length - 1, total);
  const selected = attachment.replaceText === false && items.length === 1;
  const title = valueText(attachment.title) || (attachment.entityType === 'unit' ? 'Departamentos' : 'Propiedades');
  return <section className="reservation-carousel" aria-label={title}>
    <div className="reservation-carousel-heading"><strong>{title}</strong><span>{selected ? 'Opción elegida' : `${first}–${last} de ${total}`}</span></div>
    <div className="reservation-carousel-navigation">
      <button type="button" className="reservation-scroll-arrow" aria-label="Ver opción anterior" onClick={() => scroll(-1)} disabled={edges.start}>‹</button>
      <div ref={track} className="reservation-carousel-track" role="list" aria-label={title} tabIndex={0} onScroll={updateEdges}
        onKeyDown={event => { if (event.target === event.currentTarget && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); scroll(event.key === 'ArrowLeft' ? -1 : 1); } }}>
        {items.map((item, index) => {
          const itemTitle = valueText(item.title) || 'Alojamiento';
          const number = Number.isSafeInteger(item.number) && item.number > 0 && item.number <= 10 ? item.number : index + 1;
          const features = item.features && typeof item.features === 'object' && !Array.isArray(item.features) ? Object.entries(item.features) : [];
          return <article className="reservation-card" role="listitem" key={`${item.parentId || ''}:${item.id || index}`}>
            <CardPhotos images={item.images} title={itemTitle} />
            {item.imageCaption && <p className="reservation-image-caption">{valueText(item.imageCaption)}</p>}
            <div className="reservation-card-body">
              <h4><span className="reservation-card-number" aria-label={`Opción ${number}`}>{number}.</span> {itemTitle}</h4>
              {item.location && <p className="reservation-card-location"><span aria-hidden="true">⌖</span> {valueText(item.location)}</p>}
              {item.description && <p className="reservation-card-description">{valueText(item.description)}</p>}
              {features.length > 0 && <dl className="reservation-card-features">{features.map(([label, value]) =>
                <div key={label}><dt>{label}</dt><dd>{typeof value === 'boolean' ? value ? 'Sí' : 'No' : valueText(value)}</dd></div>)}</dl>}
              {item.priceText && <p className="reservation-card-price">{valueText(item.priceText)}</p>}
              <Actions actions={item.actions} onAction={onAction} disabled={disabled} />
            </div>
          </article>;
        })}
      </div>
      <button type="button" className="reservation-scroll-arrow" aria-label="Ver opción siguiente" onClick={() => scroll(1)} disabled={edges.end}>›</button>
    </div>
    <Actions actions={attachment.actions} onAction={onAction} disabled={disabled} page />
  </section>;
}

function Gallery({ attachment, onAction, disabled }) {
  const title = valueText(attachment.title) || 'Alojamiento', images = photos(attachment.images);
  return <section className="reservation-gallery" aria-label={`Galería de ${title}`}>
    <div className="reservation-carousel-heading"><strong>{title}</strong><span>{images.length} {images.length === 1 ? 'foto' : 'fotos'}</span></div>
    {attachment.imageCaption && <p className="reservation-image-caption">{valueText(attachment.imageCaption)}</p>}
    <div className="reservation-gallery-actions"><Actions actions={attachment.actions} onAction={onAction} disabled={disabled} />
      <Actions actions={attachment.actions} onAction={onAction} disabled={disabled} page /></div>
    {images.length ? <div className="reservation-gallery-grid">{images.map((photo, index) =>
      <figure key={photo.url}><Photo photo={photo} title={title} /><figcaption>Foto {index + 1} de {images.length}{photo.alt && photo.alt !== title ? ` · ${photo.alt}` : ''}</figcaption></figure>)}</div>
      : <Photo title={title} />}
  </section>;
}

/** Display-only media. Entity validation and flow decisions belong to the shared reducer. */
export default function ReservationAttachments({ attachments, onAction, disabled = false }) {
  if (!Array.isArray(attachments)) return null;
  const supported = attachments.filter(attachment => attachment && ['carousel', 'gallery'].includes(attachment.type));
  if (!supported.length) return null;
  return <div className="reservation-attachments">{supported.map((attachment, index) => attachment.type === 'carousel'
    ? <Carousel key={`carousel:${attachment.collectionId || index}:${attachment.page || 0}`} attachment={attachment} onAction={onAction} disabled={disabled} />
    : <Gallery key={`gallery:${attachment.entityType}:${attachment.parentId || ''}:${attachment.id || index}`} attachment={attachment} onAction={onAction} disabled={disabled} />)}</div>;
}
