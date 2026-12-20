//! Moving front for the lower triangle of [0 Fᵀ; F K]. Retain the load
//! columns and only nodes touching an unassembled brick. On the last brick
//! containing a node its three coordinates can be condensed permanently.
//! The final block is -Fᵀ K⁻¹ F. No full displacement history is stored.
pub(super) struct Front {
    pub rows: Vec<Vec<f64>>,
    slot: Vec<Option<usize>>,
    node: Vec<usize>,
    loads: usize,
}
impl Front {
    pub fn new(count: usize, loads: usize) -> Self {
        Self {
            rows: vec![vec![0.; loads]; loads],
            slot: vec![None; count],
            node: vec![],
            loads,
        }
    }
    pub fn insert(&mut self, id: usize) -> Option<usize> {
        if id == 0 {
            return None;
        } // Entire inlet annulus is clamped.
        if let Some(at) = self.slot[id] {
            return Some(at);
        }
        let n = self.rows.len();
        self.slot[id] = Some(n);
        self.node.push(id);
        self.rows.extend((0..3).map(|_| vec![0.; n + 3]));
        Some(n)
    }

    pub fn release(&mut self, ids: &[usize]) -> Result<(), String> {
        let a = &mut self.rows;
        let mut end = a.len();
        for &id in ids {
            end -= 3;
            let at = self.slot[id].take().unwrap();
            if at != end {
                // Swap entire displacement triples. Read only lower entries.
                for k in 0..3 {
                    let i = at + k;
                    let j = end + k;
                    let (before, after) = a.split_at_mut(j);
                    let last = &mut after[0];
                    let row = &mut before[i];
                    row[..i].swap_with_slice(&mut last[..i]);
                    std::mem::swap(&mut row[i], &mut last[j]);
                    for r in i + 1..j {
                        std::mem::swap(&mut before[r][i], &mut last[r]);
                    }
                    for r in &mut after[1..] {
                        r.swap(i, j);
                    }
                }
                let moved = *self.node.last().unwrap();
                self.slot[moved] = Some(at);
                self.node[(at - self.loads) / 3] = moved;
            }
            self.node.pop();
        }
        while a.len() > end {
            let n = a.len();
            let stop = end.max(n.saturating_sub(4));
            // Scale and triangularize a small pivot panel before streaming
            // once through the rest of the front for its Schur update.
            for i in (stop..n).rev() {
                let (head, tail) = a.split_at_mut(i);
                let p = &mut tail[0];
                if !(p[i] > 0. && p[i].is_finite()) {
                    return Err("Nonpositive solid tee stiffness pivot".into());
                }
                let inv = 1. / p[i].sqrt();
                for v in &mut p[..i] {
                    *v *= inv;
                }
                for j in stop..i {
                    let w = p[j];
                    for (v, &x) in head[j][..=j].iter_mut().zip(p.iter()) {
                        *v -= w * x;
                    }
                }
            }
            let (head, tail) = a.split_at_mut(stop);
            if let [p, q, r, s] = tail {
                for (i, row) in head.iter_mut().enumerate() {
                    let (x, y, z, w) = (p[i], q[i], r[i], s[i]);
                    if x == 0. && y == 0. && z == 0. && w == 0. {
                        continue;
                    }
                    let k = i + 1;
                    let (p, q, r, s) = (&p[..k], &q[..k], &r[..k], &s[..k]);
                    for (j, v) in row[..k].iter_mut().enumerate() {
                        *v -= (x * p[j] + y * q[j]) + (z * r[j] + w * s[j]);
                    }
                }
            } else {
                for p in tail {
                    for (i, row) in head.iter_mut().enumerate() {
                        let x = p[i];
                        if x == 0. {
                            continue;
                        }
                        for (v, &y) in row[..=i].iter_mut().zip(p.iter()) {
                            *v -= x * y;
                        }
                    }
                }
            }
            a.truncate(stop);
        }
        Ok(())
    }
}
