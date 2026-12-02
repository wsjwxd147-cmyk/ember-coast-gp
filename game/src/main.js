// main.js — Ember Coast GP bootstrap: create the game, expose a small
// debug handle for play-testing, and run the animation loop.
import { Game } from './game.js';

const canvas = document.getElementById('game');
const game = new Game(canvas);

// Debug / test handle (read-only snapshot; harmless in normal play).
window.__game = {
  get state() { return game.state; },
  get lap() { return game.player.progress.lap; },
  get speedKmh() { return Math.round(Math.abs(game.player.speed) * 0.36); },
  get position() { return game.positionOf(game.player); },
  get raceTime() { return game.raceTime; },
  get offTrack() { return game.player.offTrack; },
  get offTrackCount() { return game.cars.filter((c) => c.offTrack).length; },
  get cars() {
    return game.cars.map((c) => ({
      name: c.name, speed: Math.round(Math.abs(c.speed) * 0.36),
      lap: c.progress.lap, offTrack: c.offTrack,
      prog: +c.progress.raceProgress().toFixed(3),
      x: Math.round(c.x), y: Math.round(c.y),
      angle: +c.angle.toFixed(3),
      dist: Math.round(c.track.nearest(c.x, c.y, c.hint).dist),
      unwrapped: Math.round(c.progress.unwrapped),
    }));
  },
  start() { game.startRace(); },
};

game.start();
