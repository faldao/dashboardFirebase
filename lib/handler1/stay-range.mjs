export function validStayRange(checkin, checkout) {
  const stamp = value => {
    if (typeof value !== 'string' || !/^\d{2}\/\d{2}\/\d{4}$/u.test(value)) return NaN;
    const [day, month, year] = value.split('/').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() : NaN;
  };
  return stamp(checkout) > stamp(checkin);
}

export function invalidStayRangeMessage(language) {
  if (language === 'en') return 'The check-out date must be after the check-in date, and both dates must be valid. What are the correct dates?';
  if (language === 'pt') return 'A data de saída deve ser posterior à data de entrada, e ambas devem ser válidas. Quais são as datas corretas?';
  return 'La fecha de salida tiene que ser posterior a la de ingreso, y ambas fechas tienen que ser válidas. ¿Me pasás las fechas correctas?';
}
