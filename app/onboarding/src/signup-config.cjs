// What the sign-up flow offers, in one place. Nothing here is a secret.
module.exports={
  // A new setup opens with the four screens. The way back to the eight steps is a button there; AHI_SIGNUP=0 is one for a computer.
  on:process.env.AHI_SIGNUP!=='0',
  // "Always on": a server of the owner's own. AHI_SIGNUP_SERVER=0 leaves only "This computer".
  serverOffered:process.env.AHI_SIGNUP_SERVER!=='0',
  hostinger:{
    buy:'https://www.hostinger.com/vps-hosting', // a plain link. An affiliate link replaces it here, with affiliate:true
    affiliate:false,                             // true shows the disclosure beside the button
    discount:null,                               // a sentence, only when Hostinger has approved it in writing
    price:null,                                  // {text,asOf} when there is a price to show; else "Hostinger shows it before you pay"
    tokens:'https://hpanel.hostinger.com/profile/api',
  },
};
