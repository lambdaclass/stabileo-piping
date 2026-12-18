"""Two viscous devices on the asymmetric frame. Regenerate with Python 3 and NumPy.

Uses the independent out-of-plane matrices from asymmetric_arms.py. Integrate
motion and dissipated work with explicit RK4, without calling the Rust solver.
"""
import json
import numpy as np

from asymmetric_arms import modes


def run(spans, steps, count, model):
    omega, phi = model[:2]
    w = omega[:count]
    # N1 along +Z and halfway along the third arm (N31) along -Z.
    axes = phi[[0, 3 * (2 * spans + spans // 2)], :count].copy()
    axes[1] *= -1
    c = np.array([5000., 12000.])
    dead = np.array([0.006, 0.002])
    load = 1000 * phi[0, :count]
    dt = 0.24 / steps

    def law(v):
        speed = axes @ v
        force = -c * (speed - np.clip(speed, -dead, dead))
        return speed, force

    def rate(state):
        q, v = state[:count], state[count:2*count]
        speed, force = law(v)
        acc = load + axes.T @ force - w**2 * q - 0.07 * w * v
        modal_loss = np.dot(0.07 * w, v**2)
        return np.concatenate((v, acc, [modal_loss], -force * speed))

    state = np.zeros(2*count+3)
    history = np.zeros((steps + 1, 2))
    for j in range(steps):
        k1 = rate(state)
        k2 = rate(state + dt/2*k1)
        k3 = rate(state + dt/2*k2)
        k4 = rate(state + dt*k3)
        state += dt/6 * (k1 + 2*k2 + 2*k3 + k4)
        history[j+1] = law(state[count:2*count])[1]
    # Work of the prescribed constant force equals stored energy plus both losses.
    q, v = state[:count], state[count:2*count]
    stored = 0.5 * (v @ v + (w*q) @ (w*q))
    np.testing.assert_allclose(load @ q, stored + state[-3:].sum(), rtol=0, atol=1e-8)
    # 48 mid-interval samples coincide with both Rust grids.
    assert steps % 96 == 0
    result = []
    for i, f in enumerate(history.T):
        assert f.min() < 0 < f.max() and state[-2+i] > 0
        peak = np.argmax(abs(f))
        result.append(dict(force_n=f[peak], time_s=peak*dt, energy_j=state[-2+i],
                           samples_n=f[steps//96::steps//48]))
    return result


if __name__ == "__main__":
    coarse, fine = modes(24), modes(48)
    cases = []
    for count in (4, 9):
        a = run(24, 14400, count, coarse)
        b = run(48, 28800, count, fine)
        for x, y in zip(a, b):
            for key in y:
                tol = dict(time_s=0.00002, energy_j=0.00001).get(key, 0.01)
                np.testing.assert_allclose(x[key], y[key], rtol=0, atol=tol)
                y[key] = np.round(y[key], 10).tolist()
        cases.append(b)
    print(json.dumps(cases, indent=2, allow_nan=False))
