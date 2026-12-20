//! Local CPU inference for the two recurrent music separators.
//! The asset stream contains only fixed-size, row-quantized weight matrices,
//! row gains and biases. Shapes are fixed here, not supplied by the file.
mod matrix;
mod simd;
use matrix::{quantize, Params};
use std::cell::RefCell;

#[derive(Default)]
struct Engine {
    weights: [Vec<f32>; 4],
    input: Vec<f32>,
    output: Vec<f32>,
    banks: [resample::Bank; 2],
    // Plans and backing storage are stable for the worker's source rate.
    plan: Option<fourier::Plan>,
    spectrum: Vec<fourier::C>,
}

thread_local! { static STATE:RefCell<Engine> = RefCell::default(); }

#[no_mangle]
pub fn model(slot: usize, bytes: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        let w = &mut s.weights[slot];
        w.resize(bytes / 4, 0.);
        w.as_mut_ptr()
    })
}

#[no_mangle]
pub fn input(n: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.input.resize(n, 0.);
        s.input.as_mut_ptr()
    })
}

fn bidirectional(params: &mut Params, x: &[f32], k: usize, h: usize) -> Vec<f32> {
    let frames = x.len() / k;
    let mut out = vec![0.; frames * h * 2];
    for d in 0..2 {
        let mut gates = params.layer(k, h * 4).run(x);
        let recur = params.layer(h, h * 4);
        let mut state = vec![0.; h];
        let mut q = vec![0i16; h];
        let mut scale = 0.;
        let limit = recur.limit();
        for j in 0..frames {
            let t = if d == 0 { j } else { frames - j - 1 };
            let v = &mut gates[t * 4 * h..(t + 1) * 4 * h];
            if j > 0 {
                recur.recurrent(&q, scale, v);
            }
            let next = &mut out[(2 * t + d) * h..(2 * t + d + 1) * h];
            simd::gates(v, &mut state, next);
            scale = quantize(next, &mut q, limit);
        }
    }
    out
}

fn network(
    params: &mut Params,
    features: &[f32],
    n_in: usize,
    d: usize,
    h: usize,
    depth: usize,
    n_out: usize,
) -> Vec<f32> {
    let mut x = params.layer(n_in, d).run(features);
    for block in x.chunks_exact_mut(4) {
        let y = simd::tanh(simd::load(block));
        simd::store(block, y);
    }
    let mut y = bidirectional(params, &x, d, h);
    for _ in 1..depth {
        y = bidirectional(params, &y, 2 * h, h);
    }
    let mut concat = Vec::with_capacity(x.len() + y.len());
    for (a, b) in x.chunks_exact(d).zip(y.chunks_exact(2 * h)) {
        concat.extend_from_slice(a);
        concat.extend_from_slice(b);
    }
    let mut bridge = params.layer(d + 2 * h, d).run(&concat);
    for v in &mut bridge {
        *v = v.max(0.);
    }
    let out = params.layer(d, n_out).run(&bridge);
    assert!(params.0.is_empty());
    out
}

#[no_mangle]
pub fn umx(slot: usize, frames: usize) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        const K: usize = 1487;
        const B: usize = 2049;
        const D: usize = 2976; // 2 * K plus SIMD padding
        assert_eq!(s.input.len(), 2 * B * frames);
        let mut params = Params(&s.weights[slot]);
        let mean = params.take(K);
        let scale = params.take(K);
        let mut x = vec![0.; D * frames];
        for c in 0..2 {
            for i in 0..K {
                for t in 0..frames {
                    x[t * D + c * K + i] = (s.input[(c * B + i) * frames + t] + mean[i]) * scale[i];
                }
            }
        }
        let mask = network(&mut params, &x, D, 512, 256, 3, B * 2);
        s.output.resize(s.input.len(), 0.);
        for i in 0..2 * B {
            for t in 0..frames {
                s.output[i * frames + t] = s.input[i * frames + t] * mask[t * B * 2 + i].max(0.);
            }
        }
        s.output.as_ptr()
    })
}

mod fourier;
#[cfg(not(target_feature = "simd128"))]
mod lanes;
mod lite;
mod resample;
mod spatial;
mod spectral;

#[no_mangle]
pub fn analyse(channels: usize, gain: f32) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let plan = s
            .plan
            .get_or_insert_with(|| fourier::Plan::new(spectral::N));
        spectral::analyse::<true>(plan, &s.input, &mut s.output, channels, gain);
        s.output.as_ptr()
    })
}

#[no_mangle]
pub fn synthesise(channels: usize, gain: f32) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let frames = s.input.len() / (4 * spectral::B);
        let plan = s
            .plan
            .get_or_insert_with(|| fourier::Plan::new(spectral::N));
        s.output.resize((frames - 1) * spectral::H * channels, 0.);
        spectral::synthesise::<true>(plan, &s.input, &mut s.output, channels, gain);
        s.output.as_ptr()
    })
}
