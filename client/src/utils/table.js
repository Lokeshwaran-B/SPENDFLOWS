export function sortRows(rows, sort, getValue) {
  if (!sort.key) return rows;

  const direction = sort.direction === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => {
      const value = getValue(row, sort.key);
      return { row, index, value: Number.isNaN(value) ? null : value };
    })
    .sort((a, b) => {
      if (a.value == null && b.value == null) return a.index - b.index;
      if (a.value == null) return 1;
      if (b.value == null) return -1;

      let comparison;
      if (typeof a.value === 'number' && typeof b.value === 'number') {
        comparison = a.value - b.value;
      } else {
        comparison = String(a.value).localeCompare(String(b.value), undefined, {
          numeric: true,
          sensitivity: 'base'
        });
      }
      return comparison === 0 ? a.index - b.index : comparison * direction;
    })
    .map(({ row }) => row);
}
